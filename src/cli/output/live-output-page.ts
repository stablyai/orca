import { createHash } from 'node:crypto'
import { getPresentStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

// Allow for the footer and, in JSON, up to twice the bytes when escaping serialized JSON.
const PAGE_BYTES = 3 * 1024

export const OUTPUT_OFFSET_FLAG = 'output-offset'
export const OUTPUT_OFFSET_NOTE =
  '--output-offset 0 starts bounded live output pages. Repeat the same query with the full offset from the footer or nextOutputOffset in JSON. Concatenate the JSON text fields before parsing. If the output changes, discard the collected pages and restart with --output-offset 0.'

const RESTART = 'Output changed; discard previous pages and restart with --output-offset 0'
type OutputPosition = { offset: number; at?: number; fingerprint?: string }

export function outputPosition(flags: Map<string, string | boolean>): OutputPosition | undefined {
  const raw = getPresentStringFlag(flags, OUTPUT_OFFSET_FLAG)
  if (raw === undefined) {
    return undefined
  }
  const [bytes, timestamp, fingerprint] = raw.split(':')
  const offset = Number(bytes)
  const at = timestamp === undefined ? undefined : Number(timestamp)
  if (
    !/^\d+(?::\d+:[a-f0-9]{64})?$/.test(raw) ||
    !Number.isSafeInteger(offset) ||
    (at !== undefined && !Number.isSafeInteger(at)) ||
    (offset !== 0 && !fingerprint)
  ) {
    throw new RuntimeClientError('invalid_argument', RESTART)
  }
  return { offset, at, fingerprint }
}

export function printLiveOutputPage(
  text: string,
  { offset, at, fingerprint: expected }: OutputPosition & { at: number },
  json: boolean
): void {
  const output = Buffer.from(text)
  const fingerprint = createHash('sha256').update(output).digest('hex')
  if (offset !== 0 && expected !== fingerprint) {
    throw new RuntimeClientError('invalid_argument', RESTART)
  }
  const page = lookAroundOutputPage(output, offset, json ? PAGE_BYTES / 2 : PAGE_BYTES)
  if (!page) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Invalid output offset; restart with --output-offset 0'
    )
  }
  const { nextOffset } = page
  const continuation = nextOffset === undefined ? undefined : `${nextOffset}:${at}:${fingerprint}`
  if (json) {
    console.log(
      JSON.stringify({
        text: page.text,
        nextOffset: nextOffset ?? null,
        nextAt: nextOffset === undefined ? undefined : at,
        nextOutputOffset: continuation ?? null
      })
    )
    return
  }
  const footer =
    continuation === undefined ? 'End of output.' : `More: --output-offset ${continuation}`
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
