import type { GoogleApi } from './google-api-client'
import { getSpreadsheet } from './google-sheets'
import { changeSheet, newTabReply } from './google-sheets-batch'
import { editedSheet } from './google-sheets-edit-target'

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
