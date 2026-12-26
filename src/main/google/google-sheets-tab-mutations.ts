import { GoogleToolError, type GoogleApi } from './google-api-client'
import { getSpreadsheet } from './google-sheets'
import { changedSheetReply, changeSheet, newTabReply } from './google-sheets-batch'
import { editedSheet, sheetTarget, type SheetSelection } from './google-sheets-edit-target'

export async function createSheetTab(api: GoogleApi, args: { ref: string; title: string }) {
  const spreadsheet = await getSpreadsheet(api, args.ref)
  const tab = await changeSheet(
    api,
    spreadsheet.spreadsheetId,
    { addSheet: { properties: { title: args.title } } },
    newTabReply('addSheet')
  )
  return editedSheet(api, spreadsheet, tab, 'Created tab')
}

export async function renameSheetTab(api: GoogleApi, args: SheetSelection & { title: string }) {
  const { spreadsheet, tab } = await sheetTarget(api, args)
  await changeSheet(
    api,
    spreadsheet.spreadsheetId,
    {
      updateSheetProperties: {
        properties: { sheetId: tab.sheetId, title: args.title },
        fields: 'title'
      }
    },
    changedSheetReply
  )
  return editedSheet(api, spreadsheet, { ...tab, title: args.title }, 'Renamed tab')
}

export async function duplicateSheetTab(api: GoogleApi, args: SheetSelection & { title: string }) {
  const { spreadsheet, tab } = await sheetTarget(api, args)
  const created = await changeSheet(
    api,
    spreadsheet.spreadsheetId,
    { duplicateSheet: { sourceSheetId: tab.sheetId, newSheetName: args.title } },
    newTabReply('duplicateSheet')
  )
  return editedSheet(api, spreadsheet, created, 'Duplicated tab')
}

export async function deleteSheetTab(api: GoogleApi, args: { ref: string; tab: string }) {
  if (!args.tab.trim()) {
    throw new GoogleToolError('Name the tab to delete with --tab.')
  }
  const { spreadsheet, tab } = await sheetTarget(api, args)
  if (spreadsheet.sheets.length <= 1) {
    throw new GoogleToolError('Cannot delete the last tab in a spreadsheet.')
  }
  await changeSheet(
    api,
    spreadsheet.spreadsheetId,
    { deleteSheet: { sheetId: tab.sheetId } },
    changedSheetReply
  )
  return editedSheet(api, spreadsheet, tab, 'Deleted tab')
}
