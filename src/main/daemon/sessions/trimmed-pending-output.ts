import { mayBeCappedPartialEscapeTail } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '#shared/terminal/replay/terminal-scrollback-policy'
import type { PendingOutputRecord } from '../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'

type KeptTail = { base: TerminalSnapshot; records: PendingOutputRecord[] }

const MAX_CARRIED_STYLES = 64
const SCAN_CHARS = 16 * 1024
// 20 terminals reopen together: 80 ms at most for checks that lead nowhere, and a quarter of a frame each.
const CHECK_BUDGET_MS = 4
// Anything but text, line ends, and sequences that never move the cursor up nor change how later lines scroll.
const NOT_PLAIN_OUTPUT =
  // oxlint-disable-next-line no-control-regex -- terminal output is made of control characters
  /[\x00-\x06\x0e-\x1a\x1c-\x1f\x7f-\x9f]|\x1b(?!\[(?:[\d;:]*[@CDGKPXm]|0?J|\?(?:1|12|25|1004|2004)[hl])|\](?:[012789]|133|633|777);[^\x00-\x1f\x7f-\x9f]*(?:\x07|\x1b\\)|[=>\\]|(?:\[[\d;:?]*|\][^\x00-\x1f\x7f-\x9f]*\x1b?)?$)/
// oxlint-disable-next-line no-control-regex -- see above
const SCROLL_REGION = /\x1b\[[\d;]*r/
// oxlint-disable-next-line no-control-regex -- see above
const STYLE = /\x1b\[[\d;:]*m/g
// oxlint-disable-next-line no-control-regex -- see above
const LINK = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/

/** Where the last `lineEnds` complete lines begin, or 0. */
function startOfLastLines(text: string, lineEnds: number): number {
  let at = text.length
  for (let left = lineEnds; left > 0; left--) {
    at = text.lastIndexOf('\n', at - 1)
    if (at <= 0) {
      return 0
    }
  }
  return text[at - 1] === '\r' ? at + 1 : 0
}

/** Both ends first: a program that redraws its screen, or did before this output, shows it at once. */
function isPlainOutput(text: string, deadline: number): boolean {
  // No plain sequence spans a line end, so each run of lines can be judged alone.
  const oldestEnd = text.indexOf('\n', SCAN_CHARS) + 1 || text.length
  let end = text.length
  let oldestSeen = false
  while (end > 0) {
    const start = end > SCAN_CHARS ? text.lastIndexOf('\n', end - SCAN_CHARS) + 1 : 0
    if (performance.now() > deadline || NOT_PLAIN_OUTPUT.test(text.slice(start, end))) {
      return false
    }
    if (!oldestSeen && NOT_PLAIN_OUTPUT.test(text.slice(0, oldestEnd))) {
      return false
    }
    oldestSeen = true
    end = start
  }
  return true
}

/** The colors and the link still set at the end of `text`; null when too many to carry or out of time. */
function openStyles(text: string, deadline: number): string | null {
  const reset = Math.max(text.lastIndexOf('\x1b[0m'), text.lastIndexOf('\x1b[m'), 0)
  // A style only assigns, so its last use alone counts.
  const newestFirst = new Set<string>()
  let end = text.length
  while (end > reset) {
    const start = Math.max(text.lastIndexOf('\n', end - SCAN_CHARS) + 1, reset)
    for (const style of (text.slice(start, end).match(STYLE) ?? []).toReversed()) {
      newestFirst.add(style)
    }
    if (newestFirst.size > MAX_CARRIED_STYLES || performance.now() > deadline) {
      return null
    }
    end = start
  }
  const link = text.lastIndexOf('\x1b]8;')
  const openLink = link === -1 ? '' : (LINK.exec(text.slice(link))?.[0] ?? '')
  return [...newestFirst].toReversed().join('') + openLink
}

/** Drops output whose rows a replay would push out of its scrollback anyway; unchanged when that can't be proven in time. */
export function trimKeptOutput(tail: KeptTail): KeptTail {
  const deadline = performance.now() + CHECK_BUDGET_MS
  const { base, records } = tail
  const pending = base.pendingEscapeTailAnsi ?? ''
  if (
    base.modes.alternateScreen ||
    mayBeCappedPartialEscapeTail(pending) ||
    SCROLL_REGION.test(base.rehydrateSequences + base.snapshotAnsi)
  ) {
    return tail
  }
  let text = pending
  for (const record of records) {
    if (record.kind !== 'output') {
      return tail
    }
    text += record.data
  }
  // Two screens push out the base; the rest fills a whole screen and its scrollback.
  const start = startOfLastLines(text, DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT + 3 * base.rows)
  const styles =
    start > 0 && isPlainOutput(text, deadline) ? openStyles(text.slice(0, start), deadline) : null
  if (styles === null) {
    return tail
  }
  return {
    base: { ...base, pendingEscapeTailAnsi: undefined },
    records: [{ kind: 'output', data: `${styles}\r\n${text.slice(start)}` }]
  }
}
