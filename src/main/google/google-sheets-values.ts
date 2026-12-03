// Keep Sheets GETs below practical Google front-end URL limits, including encoded tab names.
import { z } from 'zod'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'

export const ValuesSchema = z.object({
  range: z.string(),
  values: z.array(z.array(z.unknown())).default([])
})

const MAX_BATCH_URL_BYTES = 8 * 1024

function sheetValueBatchUrls(base: URL, ranges: readonly string[]): URL[] {
  const batches: URL[] = []
  let batch = new URL(base)
  for (const range of ranges) {
    const next = new URL(batch)
    next.searchParams.append('ranges', range)
    if (Buffer.byteLength(next.href) <= MAX_BATCH_URL_BYTES) {
      batch = next
      continue
    }
    if (batch.searchParams.has('ranges')) {
      batches.push(batch)
    }
    batch = new URL(base)
    batch.searchParams.append('ranges', range)
    if (Buffer.byteLength(batch.href) > MAX_BATCH_URL_BYTES) {
      throw new GoogleToolError('A spreadsheet range is too long to read in one request.')
    }
  }
  if (batch.searchParams.has('ranges')) {
    batches.push(batch)
  }
  return batches
}

/** Requested ranges in order, fetched sequentially with each complete URL under the budget. */
export async function readSheetValueRanges(
  api: GoogleApi,
  base: URL,
  ranges: readonly string[]
): Promise<z.infer<typeof ValuesSchema>[]> {
  // Plan every batch first, so an oversized single range fails before any values are fetched.
  const batches = sheetValueBatchUrls(base, ranges)
  const values: z.infer<typeof ValuesSchema>[] = []
  for (const url of batches) {
    const answer = await api.get(
      'sheets',
      url.toString(),
      parseGoogleJson(z.object({ valueRanges: z.array(ValuesSchema).default([]) }))
    )
    values.push(...answer.valueRanges)
  }
  return values
}
