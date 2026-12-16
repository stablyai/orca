import { getPresentStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

// Allow for the footer and, in JSON, up to twice the bytes when escaping serialized JSON.
const PAGE_BYTES = 3 * 1024

export const OUTPUT_OFFSET_FLAG = 'output-offset'
export const OUTPUT_OFFSET_NOTE =
  '--output-offset 0 starts bounded live output pages. Repeat the same query with the offset from the footer. With --json, use nextOffset (append :nextAt in milliseconds if present) and concatenate the text fields before parsing the original JSON. The timestamp fixes time-based filtering and display only; each page rereads live data, not a snapshot.'

type OutputPosition = { offset: number; at?: number }

export function outputPosition(flags: Map<string, string | boolean>): OutputPosition | undefined {
  const raw = getPresentStringFlag(flags, OUTPUT_OFFSET_FLAG)
  if (raw === undefined) {
    return undefined
  }
  const [bytes, timestamp] = raw.split(':')
  const offset = Number(bytes)
  const at = timestamp === undefined ? undefined : Number(timestamp)
  if (
    !/^\d+(?::\d+)?$/.test(raw) ||
    !Number.isSafeInteger(offset) ||
    (at !== undefined && !Number.isSafeInteger(at))
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--output-offset must be a non-negative byte offset, optionally followed by :<timestamp-ms>'
    )
  }
  return { offset, at }
}

export function printLiveOutputPage(
  text: string,
  { offset, at }: OutputPosition,
  json: boolean
): void {
  const page = lookAroundOutputPage(Buffer.from(text), offset, json ? PAGE_BYTES / 2 : PAGE_BYTES)
  if (!page) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Invalid output offset; restart with --output-offset 0'
    )
  }
  const { nextOffset } = page
  if (json) {
    console.log(
      JSON.stringify({
        text: page.text,
        nextOffset: nextOffset ?? null,
        nextAt: nextOffset === undefined ? undefined : at
      })
    )
    return
  }
  const footer =
    nextOffset === undefined
      ? 'End of output.'
      : `More: --output-offset ${nextOffset}${at === undefined ? '' : `:${at}`}`
  console.log(`${page.text}\n\n${footer}`)
}

export function lookAroundOutputPage(
  output: Buffer,
  offset: number,
  pageBytes = PAGE_BYTES
): { text: string; nextOffset?: number } | null {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > output.length ||
    (offset === output.length && offset !== 0) ||
    (output[offset] & 0xc0) === 0x80
  ) {
    return null
  }

  let end = Math.min(offset + pageBytes, output.length)
  while (end < output.length && (output[end] & 0xc0) === 0x80) {
    end--
  }
  return {
    text: output.toString('utf8', offset, end),
    ...(end < output.length ? { nextOffset: end } : {})
  }
}
