import { columnNumber } from '../../shared/google/sheets-a1'
import { boundedSheetA1, boundedSheetRange } from '../../shared/google/sheets-bounded-range'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { changedSheetReply, changeSheet } from './google-sheets-batch'
import { editedSheet, sheetTarget, type SheetSelection } from './google-sheets-edit-target'

export async function sortSheet(
  api: GoogleApi,
  args: SheetSelection & { range: string; column: string; order?: 'asc' | 'desc' }
) {
  const bounds = boundedSheetRange(args.range)
  const column = args.column.trim()
  const dimensionIndex = columnNumber(column) - 1
  if (!bounds || !/^[A-Za-z]{1,3}$/.test(column)) {
    throw new GoogleToolError(
      'Give a bounded --range such as A2:F50 and a --column letter such as B.'
    )
  }
  if (dimensionIndex < bounds.startColumnIndex || dimensionIndex >= bounds.endColumnIndex) {
    throw new GoogleToolError('The sort column must be inside the selected range.')
  }
  const { spreadsheet, tab } = await sheetTarget(api, args)
  const { rowCount, columnCount } = tab.gridProperties ?? {}
  if (rowCount === undefined || columnCount === undefined) {
    throw new GoogleToolError('Google did not return the tab dimensions. Read the sheet again.')
  }
  if (bounds.endRowIndex > rowCount || bounds.endColumnIndex > columnCount) {
    throw new GoogleToolError('The sort range extends beyond this tab.')
  }
  await changeSheet(
    api,
    spreadsheet.spreadsheetId,
    {
      sortRange: {
        range: { sheetId: tab.sheetId, ...bounds },
        sortSpecs: [
          { dimensionIndex, sortOrder: args.order === 'desc' ? 'DESCENDING' : 'ASCENDING' }
        ]
      }
    },
    changedSheetReply
  )
  return editedSheet(api, spreadsheet, tab, 'Sorted range', boundedSheetA1(bounds))
}
