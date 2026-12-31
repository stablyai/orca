import { GoogleToolError } from '../google-api-client'

/** An explicit tab wins over the tab in a Sheets link; bare workbook refs start on the first tab. */
export function pickTab(
  sheet: { sheets: { properties: { title: string; sheetId?: number } }[] },
  { ref, tab: wanted }: { ref: string; tab?: string }
): string {
  const titles = sheet.sheets.map((entry) => entry.properties.title)
  if (!wanted) {
    const url = URL.parse(ref.trim())
    const gid =
      url && (new URLSearchParams(url.hash.slice(1)).get('gid') ?? url.searchParams.get('gid'))
    if (gid !== null) {
      const linked = sheet.sheets.find(({ properties }) => properties.sheetId?.toString() === gid)
      if (!linked) {
        throw new GoogleToolError(
          'The tab in that Google Sheets link was not found. Use a current link or name the tab with --tab.'
        )
      }
      return linked.properties.title
    }
    const first = titles[0]
    if (first === undefined) {
      throw new GoogleToolError('This spreadsheet has no tabs.')
    }
    return first
  }
  const found =
    titles.find((title) => title === wanted) ??
    titles.find((title) => title.toLowerCase() === wanted.toLowerCase())
  if (found === undefined) {
    throw new GoogleToolError(`No tab "${wanted}". Its tabs: ${titles.join(', ')}.`)
  }
  return found
}
