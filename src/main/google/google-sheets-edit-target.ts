import type { SheetsEditView } from '../../shared/google/google-sheets-edit-types'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { getSpreadsheet } from './google-sheets'
import { pickTab } from './google-sheets-tab'

export const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets'
export type Spreadsheet = Awaited<ReturnType<typeof getSpreadsheet>>
export type SheetSelection = { ref: string; tab?: string }
export type SheetIdentity = { sheetId: number; title: string }

export async function sheetTarget(api: GoogleApi, args: SheetSelection) {
  const spreadsheet = await getSpreadsheet(api, args.ref)
  const title = pickTab(spreadsheet, args)
  const tab = spreadsheet.sheets.find((entry) => entry.properties.title === title)?.properties
  if (tab?.sheetId === undefined || !Number.isSafeInteger(tab.sheetId) || tab.sheetId < 0) {
    throw new GoogleToolError('Google did not return an id for this tab. Read the sheet again.')
  }
  return { spreadsheet, tab: { ...tab, sheetId: tab.sheetId } }
}

export function editedSheet(
  api: GoogleApi,
  spreadsheet: Spreadsheet,
  tab: SheetIdentity,
  done: string,
  range?: string
): SheetsEditView {
  return {
    account: api.email,
    id: spreadsheet.spreadsheetId,
    title: spreadsheet.properties.title,
    link:
      spreadsheet.spreadsheetUrl ??
      `https://docs.google.com/spreadsheets/d/${spreadsheet.spreadsheetId}/edit`,
    done,
    tab: tab.title,
    sheetId: tab.sheetId,
    ...(range === undefined ? {} : { range })
  }
}
