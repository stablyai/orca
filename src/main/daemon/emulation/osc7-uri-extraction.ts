import { ownRetainedString } from '../../../shared/text/own-retained-string'

export const OSC7_PREFIX = '\x1b]7;'
// Percent encoding can triple each path byte.
const MAX_OSC7_TAIL_LENGTH = 16 * 1024
// Bounds the work one chunk of broken reports can cost.
const MAX_OSC7_REPORTS_TRIED = 64
const ESC_CODE_UNIT = 0x1b
const BEL_CODE_UNIT = 0x07
const BACKSLASH_CODE_UNIT = 0x5c

type Osc7ParseResult =
  | { kind: 'uri'; uri: string; nextIndex: number }
  | { kind: 'invalid'; nextIndex: number }
  | { kind: 'incomplete' }

function parseOsc7At(data: string, index: number): Osc7ParseResult {
  if (!data.startsWith(OSC7_PREFIX, index)) {
    return { kind: 'invalid', nextIndex: index + 1 }
  }

  const uriStart = index + OSC7_PREFIX.length
  for (let cursor = uriStart; cursor < data.length; cursor += 1) {
    const code = data.charCodeAt(cursor)
    if (code === BEL_CODE_UNIT) {
      return { kind: 'uri', uri: data.slice(uriStart, cursor), nextIndex: cursor + 1 }
    }
    if (code !== ESC_CODE_UNIT) {
      continue
    }
    if (data.charCodeAt(cursor + 1) === BACKSLASH_CODE_UNIT) {
      return { kind: 'uri', uri: data.slice(uriStart, cursor), nextIndex: cursor + 2 }
    }
    return { kind: 'invalid', nextIndex: cursor }
  }

  return { kind: 'incomplete' }
}

export function scanOsc7Uris(data: string, onUri: (uri: string) => void): void {
  if (!data.includes(OSC7_PREFIX)) {
    return
  }

  let searchStart = 0
  while (searchStart < data.length) {
    const start = data.indexOf(OSC7_PREFIX, searchStart)
    if (start === -1) {
      break
    }

    const parsed = parseOsc7At(data, start)
    if (parsed.kind === 'incomplete') {
      break
    }
    if (parsed.kind === 'uri') {
      onUri(parsed.uri)
      searchStart = parsed.nextIndex
      continue
    }
    searchStart = parsed.nextIndex
  }
}

// A later unusable URI must not hide a valid cwd in the same PTY chunk.
export function findLastOsc7Report<T>(data: string, parse: (uri: string) => T | null): T | null {
  let end = data.length
  for (let tried = 0; tried < MAX_OSC7_REPORTS_TRIED && end > 0; tried += 1) {
    const start = data.lastIndexOf(OSC7_PREFIX, end - 1)
    if (start === -1) {
      break
    }
    const candidate = parseOsc7At(data, start)
    if (candidate.kind === 'uri' && candidate.uri) {
      const report = parse(candidate.uri)
      if (report !== null) {
        return report
      }
    }
    end = start
  }
  return null
}

export function extractOscScanTail(input: string, nonOsc7Limit: number): string {
  const lastOsc = input.lastIndexOf('\x1b]')
  if (lastOsc !== -1) {
    const suffix = input.slice(lastOsc)
    const isCwdReport = suffix.startsWith(OSC7_PREFIX)
    // An open OSC keeps its body even when the chunk ends on the ESC of its ST.
    if (
      (!isCwdReport || suffix.length <= MAX_OSC7_TAIL_LENGTH) &&
      !suffix.includes('\x07') &&
      !suffix.includes('\x1b\\')
    ) {
      // Own the tail so it stops pinning the concatenated chunk it was sliced from.
      return ownRetainedString(isCwdReport ? suffix : suffix.slice(-nonOsc7Limit))
    }
  }
  return input.endsWith('\x1b') ? '\x1b' : ''
}

/** False when a carried tail shorter than `ESC ] 7 ;` cannot become it with the next chunk. */
export function osc7ScanTailMayContinue(tail: string, data: string): boolean {
  if (tail.length >= OSC7_PREFIX.length) {
    return true
  }
  return OSC7_PREFIX.startsWith(tail + data.slice(0, OSC7_PREFIX.length - tail.length))
}
