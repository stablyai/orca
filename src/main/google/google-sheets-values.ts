// Keep Sheets GETs below practical Google front-end URL limits, including encoded tab names.
import { z } from 'zod'
import { parseGoogleJson, type GoogleApi } from './google-api-client'

export const ValuesSchema = z.object({
  range: z.string(),
  values: z.array(z.array(z.unknown())).default([])
})
type SheetValues = z.infer<typeof ValuesSchema>

const MAX_BATCH_URL_BYTES = 8 * 1024

function sheetValueBatchUrls(base: URL, ranges: readonly string[]): URL[] {
  const baseBytes = Buffer.byteLength(base.href)
  const batches: URL[] = []
  let params: string[] = []
  let batchBytes = baseBytes
  const flush = (): void => {
    const url = new URL(base)
    url.search = params.join('&')
    batches.push(url)
    params = []
    batchBytes = baseBytes
  }
  for (const range of ranges) {
    const param = new URLSearchParams([['ranges', range]]).toString()
    // Each parameter adds its leading '?' or '&'.
    const paramBytes = Buffer.byteLength(param) + 1
    if (params.length > 0 && batchBytes + paramBytes > MAX_BATCH_URL_BYTES) {
      flush()
    }
    params.push(param)
    batchBytes += paramBytes
  }
  if (params.length > 0) {
    flush()
  }
  return batches
}

/** Requested ranges in order, fetched sequentially with each complete URL under the budget. */
export async function readSheetValueRanges(
  api: GoogleApi,
  base: URL,
  ranges: readonly string[]
): Promise<SheetValues[]> {
  const values: SheetValues[] = []
  for (const url of sheetValueBatchUrls(base, ranges)) {
    const answer = await api.get(
      'sheets',
      url.toString(),
      parseGoogleJson(z.object({ valueRanges: z.array(ValuesSchema).default([]) }))
    )
    values.push(...answer.valueRanges)
  }
  return values
}
