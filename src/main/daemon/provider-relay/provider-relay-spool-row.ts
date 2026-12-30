import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'

/**
 * A spool file row is `<seq> <line>\n`, raw: agent lines are split on newlines so never hold one,
 * and the file is private to the daemon that wrote it. Nothing is escaped, so writing costs no scan.
 */
export function encodeSpoolRow(seq: number, line: string): string {
  return `${seq} ${line}\n`
}

/** A row's seq prefix (`1..16` digits + `' '`) fits well within 32 chars. */
export const SPOOL_ROW_PREFIX_CHARS = 32

/** Scans a `<1..16 ASCII digits> ` prefix in `text[start..end)`; returns `-1` if not a valid prefix. */
export function scanSpoolRowSeq(text: string, start: number, end: number): number {
  const limit = Math.min(end, start + 16)
  let pos = start
  let value = 0
  while (pos < limit) {
    const ch = text.charCodeAt(pos)
    if (ch < 0x30 || ch > 0x39) {
      break
    }
    value = value * 10 + (ch - 0x30)
    pos++
  }
  if (pos === start || pos >= end || text.charCodeAt(pos) !== 0x20) {
    return -1
  }
  return pos - start === 16 ? Number(text.slice(start, pos)) : value
}

/** Parses a spool row within `text[start..end)` if its safe seq is `> after`; zero allocations when skipped. */
export function parseSpoolRowSlice(
  text: string,
  start: number,
  end: number,
  after: number
): ProviderRelayRecord | null {
  const limit = Math.min(end, start + 16)
  let pos = start
  let value = 0
  while (pos < limit) {
    const ch = text.charCodeAt(pos)
    if (ch < 0x30 || ch > 0x39) {
      break
    }
    value = value * 10 + (ch - 0x30)
    pos++
  }
  if (pos === start || pos >= end || text.charCodeAt(pos) !== 0x20) {
    return null
  }
  if (pos - start === 16) {
    value = Number(text.slice(start, pos))
    if (!Number.isSafeInteger(value)) {
      return null
    }
  }
  if (value <= after) {
    return null
  }
  return { seq: value, line: text.slice(pos + 1, end) }
}
