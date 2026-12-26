// Every tab of a spreadsheet for `orca drive read`, in as few `values:batchGet` requests as fit.
import { z } from 'zod'
import { quotedTab } from '../../shared/google/sheets-a1'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'
import { asText, getSpreadsheet, SHEETS, ValuesSchema } from './google-sheets'

// Google's front end rejects GETs past about 16 KB, headers included; half leaves them room.
const BATCH_GET_URL_MAX_CHARS = 8_000
const BatchValuesSchema = lazyZodSchema(() =>
  z.object({ valueRanges: z.array(ValuesSchema).default([]) })
)

/** Requests covering every range in order, each URL short enough to send. */
function batchGetUrls(base: string, ranges: readonly string[]): { url: string; count: number }[] {
  const batches: { url: string; count: number }[] = []
  for (const range of ranges) {
    const param = new URLSearchParams({ ranges: range }).toString()
    const last = batches.at(-1)
    if (last && last.url.length + 1 + param.length <= BATCH_GET_URL_MAX_CHARS) {
      last.url += `&${param}`
      last.count++
      continue
    }
    const url = `${base}?${param}`
    if (url.length > BATCH_GET_URL_MAX_CHARS) {
      throw new GoogleToolError(`The tab name ${range} is too long to read. Nothing was read.`)
    }
    batches.push({ url, count: 1 })
  }
  return batches
}

export async function readAllTabs(
  api: GoogleApi,
  ref: string
): Promise<{ title: string; tabs: { title: string; values: string[][]; range: string }[] }> {
  const sheet = await getSpreadsheet(api, ref)
  const titles = sheet.sheets.map((entry) => entry.properties.title)
  const batches = batchGetUrls(
    `${SHEETS}/${encodeURIComponent(sheet.spreadsheetId)}/values:batchGet`,
    titles.map(quotedTab)
  )
  const ranges: z.infer<typeof ValuesSchema>[] = []
  // One at a time: a failed batch rejects the read before later ones spend quota.
  for (const batch of batches) {
    const answer = await api.get('sheets', batch.url, parseGoogleJson(BatchValuesSchema))
    // A short answer would shift every later tab's values under the wrong title.
    if (answer.valueRanges.length !== batch.count) {
      throw new GoogleToolError('Google returned a different number of tabs than Orca asked for.')
    }
    ranges.push(...answer.valueRanges)
  }
  return {
    title: sheet.properties.title,
    tabs: ranges.map((range, index) => ({
      title: titles[index] ?? '',
      range: range.range,
      values: range.values.map((row) => row.map(asText))
    }))
  }
}
