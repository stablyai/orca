import * as z from 'zod'
import { quotedTab } from '../../shared/google/sheets-a1'
import { boundedSheetA1, boundedSheetRange } from '../../shared/google/sheets-bounded-range'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'
import {
  editedSheet,
  SHEETS_API,
  sheetTarget,
  type SheetSelection
} from './google-sheets-edit-target'

export async function clearSheet(api: GoogleApi, args: SheetSelection & { range: string }) {
  const bounds = boundedSheetRange(args.range)
  if (!bounds) {
    throw new GoogleToolError('Give a bounded range such as A1:F50, and the tab with --tab.')
  }
  const { spreadsheet, tab } = await sheetTarget(api, args)
  const range = `${quotedTab(tab.title)}!${boundedSheetA1(bounds)}`
  const result = await api.send(
    'sheets',
    {
      method: 'POST',
      url: `${SHEETS_API}/${encodeURIComponent(spreadsheet.spreadsheetId)}/values/${encodeURIComponent(range)}:clear`,
      json: {}
    },
    parseGoogleJson(z.object({ clearedRange: z.string() }))
  )
  return editedSheet(api, spreadsheet, tab, 'Cleared values', result.clearedRange)
}
