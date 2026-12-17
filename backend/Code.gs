/**
 * Home Coffee POS + BOM + Inventory REST API (Google Apps Script)
 * Deploy as Web App -> Execute as: "Me", Who has access: "Anyone"
 * Write endpoints are protected by API_PIN in the Settings tab.
 */

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    const action = p.action || 'bootstrap';
    if (action === 'bootstrap') return jsonOut(getBootstrapData());
    if (action === 'kds')       return jsonOut(getKdsQueue());
    if (action === 'analytics') return jsonOut(getAnalyticsPayload(Number(p.days || 30), p.channel || 'ALL'));
    return jsonOut({ ok: false, error: 'Unknown GET action: ' + action });
  } catch (err) {
    return jsonOut({ ok: false, error: err.message });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(12000);
    const body = JSON.parse(e.postData.contents);
    const settings = getSettingsMap();
    if (String(body.pin || '') !== String(settings.API_PIN || '')) {
      return jsonOut({ ok: false, error: 'Invalid API PIN' });
    }

    switch (body.action) {
      case 'createOrder':      return jsonOut(createOrder(body.payload));
      case 'updateTicket':     return jsonOut(updateTicketStatus(body.payload));
      case 'upsertIngredient': return jsonOut(upsertIngredient(body.payload));
      case 'upsertMenuItem':   return jsonOut(upsertMenuItem(body.payload));
      case 'upsertModifier':   return jsonOut(upsertModifier(body.payload));
      case 'upsertBomRows':    return jsonOut(upsertBomRows(body.payload));
      case 'logBatchPrep':     return jsonOut(logBatchPrep(body.payload));
      case 'adjustStock':      return jsonOut(adjustStock(body.payload));
      case 'logEventExpense':  return jsonOut(logEventExpense(body.payload));
      default:                 return jsonOut({ ok: false, error: 'Unknown POST action: ' + body.action });
    }
  } catch (err) {
    return jsonOut({ ok: false, error: err.message });
  } finally {
    lock.releaseLock();
  }
}

/* ==================== 1. READ ENDPOINTS ==================== */

function getBootstrapData() {
  const settings = getSettingsMap();
  const menu = readTable('Menu_Items');
  const modifiers = readTable('Modifiers');
  const bom = readTable('Recipes_BOM');
  const inventory = readTable('Inventory_Master');
  const batches = readTable('Batch_Recipes');
  const invMap = indexBy(inventory, 'Ingredient_ID');

  const enrichedMenu = menu.map(function(item) {
    const fixedBom = bom.filter(function(b) { return b.Item_ID === item.Item_ID; });
    let estCogs = 0;
    let maxCups = 999999;

    fixedBom.forEach(function(b) {
      const ing = invMap[b.Ingredient_ID];
      const qty = Number(b.Qty_Per_Serve || 0);
      if (ing && qty > 0) {
        estCogs += qty * Number(ing.Unit_Cost || 0);
        if (ing.Status === 'ACTIVE') {
          const possible = Math.floor(Math.max(0, Number(ing.Current_Stock || 0)) / qty);
          if (possible < maxCups) maxCups = possible;
        }
      }
    });

    if (item.Allow_Bean_Mod) {
      const defBean = modifiers.find(function(m) { return m.Group === 'Bean' && m.Is_Default && m.Active; });
      if (defBean && invMap[defBean.Linked_Ingredient_ID] && Number(defBean.Deduct_Qty) > 0) {
        const ing = invMap[defBean.Linked_Ingredient_ID];
        estCogs += Number(defBean.Deduct_Qty) * Number(ing.Unit_Cost || 0);
        const possible = Math.floor(Math.max(0, Number(ing.Current_Stock || 0)) / Number(defBean.Deduct_Qty));
        if (possible < maxCups) maxCups = possible;
      }
    }
    if (item.Allow_Milk_Mod) {
      const defMilk = modifiers.find(function(m) { return m.Group === 'Milk' && m.Is_Default && m.Active; });
      if (defMilk && invMap[defMilk.Linked_Ingredient_ID] && Number(defMilk.Deduct_Qty) > 0) {
        const ing = invMap[defMilk.Linked_Ingredient_ID];
        estCogs += Number(defMilk.Deduct_Qty) * Number(ing.Unit_Cost || 0);
        const possible = Math.floor(Math.max(0, Number(ing.Current_Stock || 0)) / Number(defMilk.Deduct_Qty));
        if (possible < maxCups) maxCups = possible;
      }
    }

    if (maxCups === 999999) maxCups = 0;
    const price = Number(item.Base_Price || 0);
    const gp = price - estCogs;

    return Object.assign({}, item, {
      Est_COGS: round4(estCogs),
      Est_GP: round4(gp),
      Est_GM_Pct: price > 0 ? round1((gp / price) * 100) : 0,
      Max_Cups_Buildable: maxCups
    });
  }).sort(function(a, b) { return Number(a.Sort_Order || 99) - Number(b.Sort_Order || 99); });

  const lowStockCount = inventory.filter(function(i) {
    return i.Status === 'ACTIVE' && Number(i.Current_Stock) <= Number(i.Reorder_Point);
  }).length;

  return {
    ok: true,
    settings: settings,
    menu: enrichedMenu,
    modifiers: modifiers,
    bom: bom,
    inventory: inventory,
    batches: batches,
    lowStockCount: lowStockCount
  };
}

function getKdsQueue() {
  const allOrders = readTable('Orders');
  const items = readTable('Order_Items');
  const attachItems = function(o) {
    return Object.assign({}, o, {
      items: items.filter(function(i) { return i.Order_ID === o.Order_ID; }).map(function(i) {
        return Object.assign({}, i, { Modifiers: safeJson(i.Modifiers_JSON, []) });
      })
    });
  };

  const queued = allOrders.filter(function(o) { return o.KDS_Status === 'QUEUED'; }).map(attachItems);
  const recentDone = allOrders.filter(function(o) { return o.KDS_Status === 'DONE'; }).slice(-12).reverse().map(attachItems);

  return { ok: true, queue: queued, recentDone: recentDone };
}

function getAnalyticsPayload(days, channel) {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);

  const settings = getSettingsMap();
  const orders = readTable('Orders').filter(function(o) {
    return o.KDS_Status !== 'VOIDED' &&
      new Date(o.Timestamp) >= cutoff &&
      (channel === 'ALL' || o.Channel === channel);
  });
  const validIds = {};
  orders.forEach(function(o) { validIds[o.Order_ID] = true; });

  const items = readTable('Order_Items').filter(function(i) { return validIds[i.Order_ID]; });
  const ledger = readTable('Inventory_Ledger').filter(function(l) { return new Date(l.Timestamp) >= cutoff; });
  const expenses = readTable('Event_Expenses').filter(function(ex) {
    return new Date(ex.Timestamp) >= cutoff && (channel === 'ALL' || ex.Channel === channel);
  });
  const inventory = readTable('Inventory_Master');

  let totalRevenue = 0, totalSaleCogs = 0, totalCups = 0;
  const paymentSplit = { QR: 0, CASH: 0 };
  const dailyMap = {};
  const hourlyMap = {};
  const drinkMap = {};
  const tz = Session.getScriptTimeZone();

  orders.forEach(function(o) {
    const rev = Number(o.Total || 0);
    const cogs = Number(o.Total_COGS || 0);
    totalRevenue += rev;
    totalSaleCogs += cogs;
    const pm = o.Payment_Method || 'CASH';
    paymentSplit[pm] = (paymentSplit[pm] || 0) + rev;

    const d = new Date(o.Timestamp);
    const dayKey = Utilities.formatDate(d, tz, 'yyyy-MM-dd');
    const hrKey = Utilities.formatDate(d, tz, 'HH:00');

    if (!dailyMap[dayKey]) dailyMap[dayKey] = { date: dayKey, revenue: 0, cogs: 0, gp: 0, orders: 0 };
    dailyMap[dayKey].revenue += rev;
    dailyMap[dayKey].cogs += cogs;
    dailyMap[dayKey].gp += (rev - cogs);
    dailyMap[dayKey].orders += 1;

    hourlyMap[hrKey] = (hourlyMap[hrKey] || 0) + rev;
  });

  items.forEach(function(i) {
    const qty = Number(i.Qty || 0);
    totalCups += qty;
    if (!drinkMap[i.Item_Name]) drinkMap[i.Item_Name] = { name: i.Item_Name, cups: 0, revenue: 0, cogs: 0, gp: 0 };
    drinkMap[i.Item_Name].cups += qty;
    drinkMap[i.Item_Name].revenue += Number(i.Line_Total || 0);
    drinkMap[i.Item_Name].cogs += Number(i.Line_COGS || 0);
    drinkMap[i.Item_Name].gp += Number(i.Line_GP || 0);
  });

  const wasteCost = ledger
    .filter(function(l) { return l.Reason === 'WASTE'; })
    .reduce(function(acc, l) { return acc + Math.abs(Number(l.Cost_Impact || 0)); }, 0);

  const eventOpex = expenses.reduce(function(acc, ex) { return acc + Number(ex.Amount_THB || 0); }, 0);
  const actualCogs = totalSaleCogs + wasteCost;
  const grossProfit = totalRevenue - actualCogs;
  const netProfit = grossProfit - eventOpex;
  const capex = Number(settings.CAPEX_BUDGET_THB || 7800);

  return {
    ok: true,
    windowDays: days,
    channel: channel,
    kpis: {
      totalOrders: orders.length,
      totalCups: totalCups,
      totalRevenue: round2(totalRevenue),
      theoreticalCogs: round2(totalSaleCogs),
      wasteCost: round2(wasteCost),
      actualCogs: round2(actualCogs),
      grossProfit: round2(grossProfit),
      grossMarginPct: totalRevenue > 0 ? round1((grossProfit / totalRevenue) * 100) : 0,
      eventOpex: round2(eventOpex),
      netProfit: round2(netProfit),
      netMarginPct: totalRevenue > 0 ? round1((netProfit / totalRevenue) * 100) : 0,
      avgOrderValue: orders.length > 0 ? round2(totalRevenue / orders.length) : 0,
      capexBudget: capex,
      capexRecoveredPct: capex > 0 ? round1((Math.max(0, netProfit) / capex) * 100) : 0
    },
    paymentSplit: paymentSplit,
    dailyTrend: Object.keys(dailyMap).sort().map(function(k) { return dailyMap[k]; }),
    hourlyRevenue: Object.keys(hourlyMap).sort().map(function(h) { return { hour: h, revenue: round2(hourlyMap[h]) }; }),
    drinkPerformance: Object.keys(drinkMap).map(function(k) {
      const d = drinkMap[k];
      return Object.assign({}, d, {
        revenue: round2(d.revenue),
        cogs: round2(d.cogs),
        gp: round2(d.gp),
        gmPct: d.revenue > 0 ? round1((d.gp / d.revenue) * 100) : 0
      });
    }).sort(function(a, b) { return b.revenue - a.revenue; }),
    lowStockAlerts: inventory
      .filter(function(i) { return i.Status === 'ACTIVE' && Number(i.Current_Stock) <= Number(i.Reorder_Point); })
      .map(function(i) { return { id: i.Ingredient_ID, name: i.Name, stock: Number(i.Current_Stock), reorder: Number(i.Reorder_Point), unit: i.Unit }; }),
    recentExpenses: expenses.slice(-15).reverse(),
    recentLedger: ledger.slice(-30).reverse()
  };
}

/* ==================== 2. ORDERS & STOCK DEDUCTION ==================== */

function createOrder(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const now = payload.clientTimestamp ? new Date(payload.clientTimestamp) : new Date();
  const tz = Session.getScriptTimeZone();
  const orderId = payload.clientOrderId || ('ORD-' + Utilities.formatDate(now, tz, 'yyyyMMdd-HHmmss') + '-' + Math.floor(Math.random() * 90 + 10));
  const dailyNo = getNextDailyOrderNo(now);

  const invMap = indexBy(readTable('Inventory_Master'), 'Ingredient_ID');
  const bomTable = readTable('Recipes_BOM');
  const modMap = indexBy(readTable('Modifiers'), 'Mod_ID');
  const menuMap = indexBy(readTable('Menu_Items'), 'Item_ID');

  const orderType = payload.orderType || 'TAKEAWAY';
  const channel = payload.channel || 'EVENT';
  const discount = Number(payload.discount || 0);

  let subtotal = 0, orderCogs = 0;
  const lineRows = [];
  const ledgerRows = [];
  const stockDeltas = {};
  const receiptItems = [];

  (payload.items || []).forEach(function(cartItem, idx) {
    const menuRow = menuMap[cartItem.itemId];
    if (!menuRow) throw new Error('Menu item not found: ' + cartItem.itemId);

    const qty = Number(cartItem.qty || 1);
    const modIds = cartItem.modifierIds || [];
    let modPriceDelta = 0;
    let unitCogs = 0;
    const modSummary = [];

    bomTable.filter(function(b) {
      return b.Item_ID === cartItem.itemId && (b.Condition === 'ALL' || b.Condition === orderType);
    }).forEach(function(b) {
      const ing = invMap[b.Ingredient_ID];
      const uc = ing ? Number(ing.Unit_Cost || 0) : 0;
      const deductTotal = Number(b.Qty_Per_Serve || 0) * qty;
      unitCogs += Number(b.Qty_Per_Serve || 0) * uc;
      stockDeltas[b.Ingredient_ID] = (stockDeltas[b.Ingredient_ID] || 0) - deductTotal;
      ledgerRows.push([
        'LOG-' + orderId + '-' + idx + '-' + b.Ingredient_ID,
        now, b.Ingredient_ID, -deductTotal, uc, round2(-deductTotal * uc), 'SALE', orderId, menuRow.Name
      ]);
    });

    modIds.forEach(function(mId) {
      const mod = modMap[mId];
      if (!mod) return;
      modPriceDelta += Number(mod.Price_Delta || 0);
      modSummary.push({ id: mod.Mod_ID, group: mod.Group, name: mod.Name, delta: Number(mod.Price_Delta || 0) });
      if (mod.Linked_Ingredient_ID && Number(mod.Deduct_Qty) > 0) {
        const ing = invMap[mod.Linked_Ingredient_ID];
        const uc = ing ? Number(ing.Unit_Cost || 0) : 0;
        const deductTotal = Number(mod.Deduct_Qty) * qty;
        unitCogs += Number(mod.Deduct_Qty) * uc;
        stockDeltas[mod.Linked_Ingredient_ID] = (stockDeltas[mod.Linked_Ingredient_ID] || 0) - deductTotal;
        ledgerRows.push([
          'LOG-' + orderId + '-' + idx + '-' + mod.Mod_ID,
          now, mod.Linked_Ingredient_ID, -deductTotal, uc, round2(-deductTotal * uc), 'SALE', orderId, menuRow.Name + ' / ' + mod.Name
        ]);
      }
    });

    const unitPrice = Number(menuRow.Base_Price) + modPriceDelta;
    const lineTotal = round2(unitPrice * qty);
    const lineCogs = round2(unitCogs * qty);
    const lineGp = round2(lineTotal - lineCogs);

    subtotal += lineTotal;
    orderCogs += lineCogs;

    lineRows.push([
      orderId + '-' + (idx + 1), orderId, now, menuRow.Item_ID, menuRow.Name,
      JSON.stringify(modSummary), qty, unitPrice, lineTotal, round4(unitCogs), lineCogs, lineGp
    ]);
    receiptItems.push({ name: menuRow.Name, qty: qty, unitPrice: unitPrice, lineTotal: lineTotal, modifiers: modSummary });
  });

  const total = round2(Math.max(0, subtotal - discount));
  const grossProfit = round2(total - orderCogs);
  const cashReceived = payload.paymentMethod === 'CASH' ? Number(payload.cashReceived || total) : total;
  const changeDue = payload.paymentMethod === 'CASH' ? round2(Math.max(0, cashReceived - total)) : 0;

  ss.getSheetByName('Orders').appendRow([
    orderId, dailyNo, now, channel, orderType, round2(subtotal), discount, total,
    round2(orderCogs), grossProfit, payload.paymentMethod || 'QR', cashReceived, changeDue, 'QUEUED', payload.notes || ''
  ]);

  if (lineRows.length) appendRows('Order_Items', lineRows);
  if (ledgerRows.length) appendRows('Inventory_Ledger', ledgerRows);
  applyInventoryDeltas(stockDeltas, now);

  return {
    ok: true,
    receipt: {
      orderId: orderId, dailyNo: dailyNo, timestamp: now.toISOString(),
      channel: channel, orderType: orderType, items: receiptItems,
      subtotal: round2(subtotal), discount: discount, total: total,
      paymentMethod: payload.paymentMethod || 'QR', cashReceived: cashReceived, changeDue: changeDue,
      notes: payload.notes || ''
    }
  };
}

function updateTicketStatus(payload) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Orders');
  const data = sheet.getDataRange().getValues();
  const h = data[0];
  const idCol = h.indexOf('Order_ID');
  const statusCol = h.indexOf('KDS_Status');

  for (let r = 1; r < data.length; r++) {
    if (data[r][idCol] === payload.orderId) {
      const prevStatus = data[r][statusCol];
      sheet.getRange(r + 1, statusCol + 1).setValue(payload.status);
      if (payload.status === 'VOIDED' && prevStatus !== 'VOIDED' && payload.reverseStock) {
        reverseOrderStock(payload.orderId);
      }
      return { ok: true, orderId: payload.orderId, status: payload.status };
    }
  }
  throw new Error('Order not found: ' + payload.orderId);
}

/* ==================== 3. BOM, INVENTORY & MENU CRUD ==================== */

function upsertIngredient(ing) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Inventory_Master');
  const data = sheet.getDataRange().getValues();
  const now = new Date();
  const id = ing.Ingredient_ID || ('ING-' + String(data.length).padStart(2, '0') + '-' + Math.floor(Math.random() * 90 + 10));

  for (let r = 1; r < data.length; r++) {
    if (data[r][0] === id) {
      const rowNum = r + 1;
      sheet.getRange(rowNum, 2, 1, 10).setValues([[
        ing.Name, ing.Category || 'Other', ing.Unit || 'g',
        Number(ing.Pack_Price || 0), Number(ing.Pack_Amt || 1),
        '=IF(F' + rowNum + '>0,E' + rowNum + '/F' + rowNum + ',0)',
        Number(ing.Current_Stock !== undefined ? ing.Current_Stock : data[r][7]),
        Number(ing.Reorder_Point || 0), ing.Status || 'ACTIVE', now
      ]]);
      return { ok: true, updated: id };
    }
  }
  const newRow = data.length + 1;
  sheet.appendRow([
    id, ing.Name, ing.Category || 'Other', ing.Unit || 'g',
    Number(ing.Pack_Price || 0), Number(ing.Pack_Amt || 1),
    '=IF(F' + newRow + '>0,E' + newRow + '/F' + newRow + ',0)',
    Number(ing.Current_Stock || 0), Number(ing.Reorder_Point || 0),
    ing.Status || 'ACTIVE', now
  ]);
  return { ok: true, created: id };
}

function upsertMenuItem(item) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Menu_Items');
  const data = sheet.getDataRange().getValues();
  const id = item.Item_ID || ('DRK-' + String(data.length).padStart(2, '0'));
  const rowVals = [
    id, item.Name, item.Category || 'Coffee', Number(item.Base_Price || 0),
    Boolean(item.Allow_Bean_Mod), Boolean(item.Allow_Milk_Mod),
    Boolean(item.Allow_Sweetness), Boolean(item.Active), Number(item.Sort_Order || data.length)
  ];
  for (let r = 1; r < data.length; r++) {
    if (data[r][0] === id) {
      sheet.getRange(r + 1, 1, 1, rowVals.length).setValues([rowVals]);
      return { ok: true, updated: id };
    }
  }
  sheet.appendRow(rowVals);
  return { ok: true, created: id };
}

function upsertModifier(mod) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Modifiers');
  const data = sheet.getDataRange().getValues();
  const id = mod.Mod_ID || ('MOD-' + Date.now());
  const rowVals = [
    id, mod.Group, mod.Name, Number(mod.Price_Delta || 0),
    mod.Linked_Ingredient_ID || '', Number(mod.Deduct_Qty || 0),
    Boolean(mod.Is_Default), Boolean(mod.Active)
  ];
  for (let r = 1; r < data.length; r++) {
    if (data[r][0] === id) {
      sheet.getRange(r + 1, 1, 1, rowVals.length).setValues([rowVals]);
      return { ok: true, updated: id };
    }
  }
  sheet.appendRow(rowVals);
  return { ok: true, created: id };
}

function upsertBomRows(payload) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Recipes_BOM');
  const data = sheet.getDataRange().getValues();
  const kept = [data[0]];
  for (let r = 1; r < data.length; r++) {
    if (data[r][1] !== payload.itemId) kept.push(data[r]);
  }
  (payload.rows || []).forEach(function(row, idx) {
    if (row.Ingredient_ID && Number(row.Qty_Per_Serve) > 0) {
      kept.push(['REC-' + payload.itemId + '-' + (idx + 1), payload.itemId, row.Ingredient_ID, Number(row.Qty_Per_Serve), row.Condition || 'ALL']);
    }
  });
  sheet.clearContents();
  sheet.getRange(1, 1, kept.length, kept[0].length).setValues(kept);
  return { ok: true, itemId: payload.itemId, rowsSaved: kept.length - 1 };
}

function logBatchPrep(payload) {
  const now = new Date();
  const batchRows = readTable('Batch_Recipes').filter(function(b) { return b.Batch_ID === payload.batchId; });
  if (!batchRows.length) throw new Error('Batch recipe not found: ' + payload.batchId);

  const multiplier = Number(payload.batches || 1);
  const actualYield = Number(payload.actualYieldQty || (Number(batchRows[0].Expected_Yield_Qty) * multiplier));
  const outId = batchRows[0].Output_Ingredient_ID;
  const invMap = indexBy(readTable('Inventory_Master'), 'Ingredient_ID');
  const refId = 'PREP-' + Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');

  const deltas = {};
  const ledgerRows = [];
  let totalBatchCost = 0;

  batchRows.forEach(function(b, i) {
    const qtyUsed = Number(b.Input_Qty) * multiplier;
    const uc = Number((invMap[b.Input_Ingredient_ID] || {}).Unit_Cost || 0);
    const cost = qtyUsed * uc;
    totalBatchCost += cost;
    deltas[b.Input_Ingredient_ID] = (deltas[b.Input_Ingredient_ID] || 0) - qtyUsed;
    ledgerRows.push([refId + '-IN-' + i, now, b.Input_Ingredient_ID, -qtyUsed, uc, round2(-cost), 'BATCH_PREP', refId, payload.notes || b.Batch_Name]);
  });

  // Optional batch packaging add-on (e.g., 4x Pkg @ 45 THB)
  const extraPkgQty = Number(payload.extraPkgQty || 0);
  if (extraPkgQty > 0 && invMap['ING-PKG']) {
    const pkgUc = Number(invMap['ING-PKG'].Unit_Cost || 0);
    const pkgCost = extraPkgQty * pkgUc;
    totalBatchCost += pkgCost;
    deltas['ING-PKG'] = (deltas['ING-PKG'] || 0) - extraPkgQty;
    ledgerRows.push([refId + '-PKG', now, 'ING-PKG', -extraPkgQty, pkgUc, round2(-pkgCost), 'BATCH_PREP', refId, 'Batch packaging']);
  }

  const newUnitCost = actualYield > 0 ? totalBatchCost / actualYield : 0;
  deltas[outId] = (deltas[outId] || 0) + actualYield;
  ledgerRows.push([refId + '-OUT', now, outId, actualYield, round4(newUnitCost), round2(totalBatchCost), 'BATCH_PREP', refId, 'Actual yield: ' + actualYield]);

  appendRows('Inventory_Ledger', ledgerRows);
  const override = {};
  override[outId] = { packPrice: round2(totalBatchCost), packAmt: actualYield };
  applyInventoryDeltas(deltas, now, override);

  return { ok: true, refId: refId, totalBatchCost: round2(totalBatchCost), actualYield: actualYield, unitCost: round4(newUnitCost) };
}

function adjustStock(payload) {
  const now = new Date();
  const invMap = indexBy(readTable('Inventory_Master'), 'Ingredient_ID');
  const ing = invMap[payload.ingredientId];
  if (!ing) throw new Error('Ingredient not found: ' + payload.ingredientId);

  let changeQty = Number(payload.changeQty || 0);
  const reason = payload.reason || 'AUDIT';
  if (reason === 'AUDIT' && payload.setExactStock !== undefined) {
    changeQty = round2(Number(payload.setExactStock) - Number(ing.Current_Stock || 0));
  }
  const uc = Number(ing.Unit_Cost || 0);
  const refId = reason + '-' + Date.now();

  appendRows('Inventory_Ledger', [[
    'LOG-' + refId, now, payload.ingredientId, changeQty, uc, round2(changeQty * uc),
    reason, refId, payload.notes || ''
  ]]);

  const deltas = {};
  deltas[payload.ingredientId] = changeQty;
  applyInventoryDeltas(deltas, now);
  return { ok: true, ingredientId: payload.ingredientId, changeQty: changeQty, reason: reason };
}

function logEventExpense(payload) {
  const now = new Date();
  const settings = getSettingsMap();
  const id = 'EXP-' + Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');
  appendRows('Event_Expenses', [[
    id, now, payload.channel || 'EVENT', payload.eventName || settings.ACTIVE_EVENT_NAME || 'Event 1',
    payload.category || 'Other', payload.description || '', Number(payload.amount || 0), payload.notes || ''
  ]]);
  return { ok: true, expenseId: id };
}

/* ==================== 4. HELPERS ==================== */

function applyInventoryDeltas(deltas, timestamp, costOverrides) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Inventory_Master');
  const data = sheet.getDataRange().getValues();
  const h = data[0];
  const idCol = h.indexOf('Ingredient_ID');
  const priceCol = h.indexOf('Pack_Price');
  const amtCol = h.indexOf('Pack_Amt');
  const stockCol = h.indexOf('Current_Stock');
  const updCol = h.indexOf('Last_Updated');

  for (let r = 1; r < data.length; r++) {
    const id = data[r][idCol];
    if (deltas[id] !== undefined) {
      const nextStock = round2(Number(data[r][stockCol] || 0) + Number(deltas[id]));
      sheet.getRange(r + 1, stockCol + 1).setValue(nextStock);
      sheet.getRange(r + 1, updCol + 1).setValue(timestamp);
    }
    if (costOverrides && costOverrides[id]) {
      sheet.getRange(r + 1, priceCol + 1).setValue(costOverrides[id].packPrice);
      sheet.getRange(r + 1, amtCol + 1).setValue(costOverrides[id].packAmt);
    }
  }
}

function reverseOrderStock(orderId) {
  const now = new Date();
  const salesLogs = readTable('Inventory_Ledger').filter(function(l) {
    return l.Ref_ID === orderId && l.Reason === 'SALE';
  });
  const deltas = {};
  const revRows = [];
  salesLogs.forEach(function(l, i) {
    const revQty = -Number(l.Change_Qty);
    deltas[l.Ingredient_ID] = (deltas[l.Ingredient_ID] || 0) + revQty;
    revRows.push([
      'REV-' + orderId + '-' + i, now, l.Ingredient_ID, revQty,
      l.Unit_Cost_Snapshot, round2(revQty * Number(l.Unit_Cost_Snapshot)),
      'VOID_REVERSAL', orderId, 'Order voided'
    ]);
  });
  if (revRows.length) appendRows('Inventory_Ledger', revRows);
  applyInventoryDeltas(deltas, now);
}

function getNextDailyOrderNo(now) {
  const tz = Session.getScriptTimeZone();
  const todayStr = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const orders = readTable('Orders');
  const countToday = orders.filter(function(o) {
    return Utilities.formatDate(new Date(o.Timestamp), tz, 'yyyy-MM-dd') === todayStr;
  }).length;
  return countToday + 1;
}

function getSettingsMap() {
  const map = {};
  readTable('Settings').forEach(function(r) { map[r.Key] = r.Value; });
  return map;
}

function readTable(name) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  return data.slice(1).map(function(row) {
    const obj = {};
    headers.forEach(function(k, i) { obj[k] = row[i]; });
    return obj;
  });
}

function appendRows(name, rows) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function indexBy(arr, key) {
  const m = {};
  arr.forEach(function(x) { m[x[key]] = x; });
  return m;
}

function safeJson(str, fallback) { try { return JSON.parse(str); } catch (e) { return fallback; } }
function round1(n) { return Math.round(n * 10) / 10; }
function round2(n) { return Math.round(n * 100) / 100; }
function round4(n) { return Math.round(n * 10000) / 10000; }
function jsonOut(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
