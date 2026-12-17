/**
 * Home Coffee POS + BOM + Inventory System — Event-Ready Edition
 * File: backend/Setup.gs
 *
 * Instructions:
 * 1. Create a new Google Sheet -> Extensions -> Apps Script.
 * 2. Paste this file into Setup.gs and backend/Code.gs into Code.gs.
 * 3. Select setupCoffeePOSDatabase in the toolbar and click Run (once).
 * 4. Update PROMPTPAY_ID and API_PIN in the Settings tab.
 */
function setupCoffeePOSDatabase() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const now = new Date();

  const schema = {
    Settings: [
      ['Key', 'Value', 'Notes'],
      ['SHOP_NAME', 'Home Coffee Bar', 'Displayed on POS header & digital receipts'],
      ['API_PIN', '1234', 'Change this before going live'],
      ['PROMPTPAY_ID', '0812345678', '10-digit Thai mobile or 13-digit Tax/ID for dynamic QR'],
      ['DEFAULT_CHANNEL', 'EVENT', 'EVENT or HOME'],
      ['ACTIVE_EVENT_NAME', 'Event 1', 'Tag attached to Event Expenses & Analytics'],
      ['CAPEX_BUDGET_THB', 7800, '2,800 Coldbrew system + 5,000 Decor (update as needed)']
    ],

    Inventory_Master: [
      ['Ingredient_ID', 'Name', 'Category', 'Unit', 'Pack_Price', 'Pack_Amt', 'Unit_Cost', 'Current_Stock', 'Reorder_Point', 'Status', 'Last_Updated'],
      ['ING-CB-BEAN',   'Coffee (Cold Brew Blend)', 'Bean',       'g',   500,  1000, '=IF(F2>0,E2/F2,0)',   3000,  1500, 'ACTIVE',       now],
      ['ING-CB-CONC',   'Cold Brew Concentrate',    'Prepped',    'g',   894,  8250, '=IF(F3>0,E3/F3,0)',   8250,  2000, 'ACTIVE',       now],
      ['ING-FILT-BEAN', 'Filter Coffee (House SO)', 'Bean',       'g',   380,  125,  '=IF(F4>0,E4/F4,0)',   625,   150,  'ACTIVE',       now],
      ['ING-MILK',      'Fresh Milk',               'Dairy',      'g',   116,  1000, '=IF(F5>0,E5/F5,0)',   5000,  1000, 'ACTIVE',       now],
      ['ING-WATER',     'Brewing Water',            'Water',      'g',   12,   1000, '=IF(F6>0,E6/F6,0)',   20000, 5000, 'ACTIVE',       now],
      ['ING-ICE',       'Ice',                      'Ice',        'g',   25,   1000, '=IF(F7>0,E7/F7,0)',   10000, 2000, 'ACTIVE',       now],
      ['ING-CUP-PL',    'Plastic Cup with Lid',     'Packaging',  'pcs', 172,  50,   '=IF(F8>0,E8/F8,0)',   150,   50,   'ACTIVE',       now],
      ['ING-CUP-PP',    'Paper Cup (Hot)',          'Packaging',  'pcs', 49,   25,   '=IF(F9>0,E9/F9,0)',   50,    20,   'ACTIVE',       now],
      ['ING-FILTER',    'Drip Filter Paper',        'Consumable', 'pcs', 386,  100,  '=IF(F10>0,E10/F10,0)', 100,  30,   'ACTIVE',       now],
      ['ING-PKG',       'Batch / Retail Pkg',       'Packaging',  'pcs', 45,   1,    '=IF(F11>0,E11/F11,0)', 20,   5,    'ACTIVE',       now],
      ['ING-TEA-1',     'Tea Base 1 (Set Cost)',    'Tea',        'g',   0,    1000, '=IF(F12>0,E12/F12,0)', 0,    500,  'PENDING_COST', now],
      ['ING-TEA-2',     'Tea Base 2 (Set Cost)',    'Tea',        'g',   0,    1000, '=IF(F13>0,E13/F13,0)', 0,    500,  'PENDING_COST', now]
    ],

    Batch_Recipes: [
      ['Batch_ID', 'Batch_Name', 'Output_Ingredient_ID', 'Expected_Yield_Qty', 'Input_Ingredient_ID', 'Input_Qty', 'Notes'],
      ['BATCH-CB', 'Cold Brew Standard Batch', 'ING-CB-CONC', 8250, 'ING-CB-BEAN', 1500, '1:8 ratio; grounds retain 2.5x weight (3,750g loss)'],
      ['BATCH-CB', 'Cold Brew Standard Batch', 'ING-CB-CONC', 8250, 'ING-WATER',   12000, '12L water -> 8,250g concentrate yield']
    ],

    Menu_Items: [
      ['Item_ID', 'Name', 'Category', 'Base_Price', 'Allow_Bean_Mod', 'Allow_Milk_Mod', 'Allow_Sweetness', 'Active', 'Sort_Order'],
      ['DRK-01', 'Coldbrew Black', 'Cold Brew', 90,  false, false, false, true,  1],
      ['DRK-02', 'Coldbrew White', 'Cold Brew', 100, false, true,  false, true,  2],
      ['DRK-03', 'Hot Hand Drip',  'Hand Drip', 140, true,  false, false, true,  3],
      ['DRK-04', 'Cold Hand Drip', 'Hand Drip', 140, true,  false, false, true,  4],
      ['DRK-05', 'Thai Tea',       'Tea',       85,  false, false, false, true,  5]
    ],

    Modifiers: [
      ['Mod_ID', 'Group', 'Name', 'Price_Delta', 'Linked_Ingredient_ID', 'Deduct_Qty', 'Is_Default', 'Active'],
      ['MOD-BEAN-HOUSE', 'Bean', 'House Single Origin (16g)',   0,  'ING-FILT-BEAN', 16, true,  true],
      ['MOD-BEAN-PREM',  'Bean', 'Guest / Micro-lot (16g)',     40, 'ING-FILT-BEAN', 16, false, true],
      ['MOD-MILK-FRESH', 'Milk', 'Fresh Milk (75g)',            0,  'ING-MILK',      75, true,  true]
    ],

    Recipes_BOM: [
      ['Recipe_ID', 'Item_ID', 'Ingredient_ID', 'Qty_Per_Serve', 'Condition'],
      // Coldbrew Black (180g: 75g CB + 75g Water + 30g Ice + Takeaway cup)
      ['REC-01', 'DRK-01', 'ING-CB-CONC', 75,  'ALL'],
      ['REC-02', 'DRK-01', 'ING-WATER',   75,  'ALL'],
      ['REC-03', 'DRK-01', 'ING-ICE',     30,  'ALL'],
      ['REC-04', 'DRK-01', 'ING-CUP-PL',  1,   'TAKEAWAY'],
      // Coldbrew White (75g CB + Milk via Modifier + 30g Ice + Takeaway cup)
      ['REC-05', 'DRK-02', 'ING-CB-CONC', 75,  'ALL'],
      ['REC-06', 'DRK-02', 'ING-ICE',     30,  'ALL'],
      ['REC-07', 'DRK-02', 'ING-CUP-PL',  1,   'TAKEAWAY'],
      // Hot Hand Drip (Bean 16g via Modifier + 250g Water + Filter + Paper cup)
      ['REC-08', 'DRK-03', 'ING-WATER',   250, 'ALL'],
      ['REC-09', 'DRK-03', 'ING-FILTER',  1,   'ALL'],
      ['REC-10', 'DRK-03', 'ING-CUP-PP',  1,   'TAKEAWAY'],
      // Cold Hand Drip (Bean 16g via Modifier + 150g Water + 130g Ice + Filter + Plastic cup)
      ['REC-11', 'DRK-04', 'ING-WATER',   150, 'ALL'],
      ['REC-12', 'DRK-04', 'ING-ICE',     130, 'ALL'],
      ['REC-13', 'DRK-04', 'ING-FILTER',  1,   'ALL'],
      ['REC-14', 'DRK-04', 'ING-CUP-PL',  1,   'TAKEAWAY'],
      // Thai Tea (Starter BOM — edit Tea Base 1 & 2 grams/costs in BOM tab)
      ['REC-15', 'DRK-05', 'ING-TEA-1',   75,  'ALL'],
      ['REC-16', 'DRK-05', 'ING-MILK',    75,  'ALL'],
      ['REC-17', 'DRK-05', 'ING-ICE',     50,  'ALL'],
      ['REC-18', 'DRK-05', 'ING-CUP-PL',  1,   'TAKEAWAY']
    ],

    Orders: [
      ['Order_ID', 'Daily_No', 'Timestamp', 'Channel', 'Order_Type', 'Subtotal', 'Discount', 'Total', 'Total_COGS', 'Gross_Profit', 'Payment_Method', 'Cash_Received', 'Change_Due', 'KDS_Status', 'Notes']
    ],

    Order_Items: [
      ['Line_ID', 'Order_ID', 'Timestamp', 'Item_ID', 'Item_Name', 'Modifiers_JSON', 'Qty', 'Unit_Price', 'Line_Total', 'Unit_COGS_Snapshot', 'Line_COGS', 'Line_GP']
    ],

    Inventory_Ledger: [
      ['Log_ID', 'Timestamp', 'Ingredient_ID', 'Change_Qty', 'Unit_Cost_Snapshot', 'Cost_Impact', 'Reason', 'Ref_ID', 'Notes']
    ],

    Event_Expenses: [
      ['Expense_ID', 'Timestamp', 'Channel', 'Event_Name', 'Category', 'Description', 'Amount_THB', 'Notes']
    ]
  };

  Object.keys(schema).forEach(function(tabName) {
    let sheet = ss.getSheetByName(tabName);
    if (!sheet) sheet = ss.insertSheet(tabName);
    sheet.clearContents();
    const rows = schema[tabName];
    sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, rows[0].length)
      .setFontWeight('bold')
      .setBackground('#111827')
      .setFontColor('#ffffff');
    sheet.autoResizeColumns(1, rows[0].length);
  });

  const defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1) {
    ss.deleteSheet(defaultSheet);
  }

  SpreadsheetApp.flush();
  Logger.log('Home Coffee POS + BOM + Inventory DB initialized (10 tabs).');
}
