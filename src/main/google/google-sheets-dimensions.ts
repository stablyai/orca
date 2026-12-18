import { GoogleToolError, type GoogleApi } from './google-api-client'
import { changedSheetReply, changeSheet } from './google-sheets-batch'
import { editedSheet, sheetTarget, type SheetSelection } from './google-sheets-edit-target'

type DimensionArgs = SheetSelection & { axis: 'rows' | 'columns'; start: number; count: number }

function dimensionRange(tab: Awaited<ReturnType<typeof sheetTarget>>['tab'], args: DimensionArgs) {
  const size = args.axis === 'rows' ? tab.gridProperties?.rowCount : tab.gridProperties?.columnCount
  if (size === undefined || !Number.isSafeInteger(size) || size < 1) {
    throw new GoogleToolError('Google did not return the tab dimensions. Read the sheet again.')
  }
  const startIndex = args.start - 1
  const endIndex = startIndex + args.count
  if (
    !Number.isSafeInteger(args.start) ||
    !Number.isSafeInteger(args.count) ||
    !Number.isSafeInteger(endIndex) ||
    args.start < 1 ||
    args.count < 1 ||
    startIndex > size
  ) {
    throw new GoogleToolError(
      `Give positive whole --start and --count values within this tab's ${args.axis}.`
    )
  }
  return {
    size,
    range: {
      sheetId: tab.sheetId,
      dimension: args.axis === 'rows' ? 'ROWS' : 'COLUMNS',
      startIndex,
      endIndex
    }
  }
}

export async function insertSheetDimensions(api: GoogleApi, args: DimensionArgs) {
  const { spreadsheet, tab } = await sheetTarget(api, args)
  const { range } = dimensionRange(tab, args)
  await changeSheet(
    api,
    spreadsheet.spreadsheetId,
    { insertDimension: { range, inheritFromBefore: range.startIndex > 0 } },
    changedSheetReply
  )
  return editedSheet(
    api,
    spreadsheet,
    tab,
    `Inserted ${args.count} ${args.axis}`,
    `${args.axis} ${args.start}:${range.endIndex}`
  )
}

export async function deleteSheetDimensions(api: GoogleApi, args: DimensionArgs) {
  const { spreadsheet, tab } = await sheetTarget(api, args)
  const { range, size } = dimensionRange(tab, args)
  if (range.endIndex > size) {
    throw new GoogleToolError(`The requested ${args.axis} extend beyond this tab.`)
  }
  if (args.count === size) {
    throw new GoogleToolError(
      `Cannot delete every ${args.axis === 'rows' ? 'row' : 'column'} in a tab.`
    )
  }
  await changeSheet(
    api,
    spreadsheet.spreadsheetId,
    { deleteDimension: { range } },
    changedSheetReply
  )
  return editedSheet(
    api,
    spreadsheet,
    tab,
    `Deleted ${args.count} ${args.axis}`,
    `${args.axis} ${args.start}:${range.endIndex}`
  )
}
