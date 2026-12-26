import type {
  AgentJournalBoundedPayload,
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { digestPayload } from '../item-lifecycle/journal-payload-bounds'
import {
  clampUtf8TextPrefix,
  clampUtf8TextTail,
  isUtf8ByteLengthWithinLimit
} from '../../../../shared/text/utf8-byte-limits'

/** A finished tool call's saved output keeps at most this many bytes, its start and end. */
export const JOURNAL_TOOL_OUTPUT_CAP_BYTES = 64 * 1024

function capMarker(byteLength: number): string {
  return `\n… output truncated when saved, ${byteLength} bytes in total …\n`
}

/** Caps a finished tool output from its prefix and suffix slices without holding the whole text. */
export function capJournalToolOutputEdges(
  prefix: string,
  suffix: string,
  byteLength: number
): string {
  const marker = capMarker(byteLength)
  const half = Math.floor((JOURNAL_TOOL_OUTPUT_CAP_BYTES - Buffer.byteLength(marker, 'utf8')) / 2)
  return `${clampUtf8TextPrefix(prefix, half)}${marker}${clampUtf8TextTail(suffix, half).text}`
}

/** The cut copy this cap keeps of a whole output, byte-identical to a saved cut row's text. */
export function capToolOutputText(
  text: string,
  byteLength = Buffer.byteLength(text, 'utf8')
): string {
  if (isUtf8ByteLengthWithinLimit(text, JOURNAL_TOOL_OUTPUT_CAP_BYTES)) {
    return text
  }
  return capJournalToolOutputEdges(text, text, byteLength)
}

/**
 * The saved row keeps an output's first and last bytes; the middle is gone for good, as in a
 * terminal's scrollback. An output a previous revision already saved whole is never cut later.
 */
export function capJournalToolOutput<T extends AgentJournalRenderItem>(
  item: T,
  previous: AgentJournalRenderItem | undefined
): T {
  const { body } = item
  if (
    body.kind !== 'tool-call' ||
    body.state === 'running' ||
    !body.output ||
    isUtf8ByteLengthWithinLimit(body.output.head, JOURNAL_TOOL_OUTPUT_CAP_BYTES)
  ) {
    return item
  }
  const { output } = body
  const saved = previous?.body
  if (
    saved?.kind === 'tool-call' &&
    saved.output?.digest === output.digest &&
    saved.output.head === output.head
  ) {
    return item
  }
  const head = capToolOutputText(output.head, output.byteLength)
  return { ...item, body: { ...body, output: { ...output, head, truncated: true } } }
}

/** The saved item with the whole output it was written from, for readers of facts in the middle (pushes). */
export function withUncappedToolOutput(
  saved: AgentJournalRenderItem,
  written: AgentJournalRenderItem
): AgentJournalRenderItem {
  return saved.body.kind === 'tool-call' &&
    written.body.kind === 'tool-call' &&
    saved.body.output?.digest === written.body.output?.digest &&
    saved.body.output?.head !== written.body.output?.head
    ? { ...saved, body: { ...saved.body, output: written.body.output } }
    : saved
}

/** A payload this cap cut for good, not a running call's temporary preview, which completion replaces. */
export function isCapCut(payload: AgentJournalBoundedPayload): boolean {
  return (
    payload.truncated &&
    payload.byteLength > JOURNAL_TOOL_OUTPUT_CAP_BYTES &&
    payload.head.includes(capMarker(payload.byteLength))
  )
}

// A cut can split a branch name or hide a destination. Unverified suffixes need their own remote.
export function savedPushLines(output: AgentJournalBoundedPayload, verified = false) {
  const { head } = output
  const marker = capMarker(output.byteLength)
  const cut = head.indexOf(marker)
  if (cut === -1) {
    return head.slice(0, head.lastIndexOf('\n') + 1)
  }
  const prefix = head.slice(0, head.lastIndexOf('\n', cut - 1) + 1)
  const remote = head.indexOf(verified ? '\n' : '\nTo ', cut + marker.length)
  return remote === -1 ? prefix : prefix + head.slice(remote + 1)
}

export function matchesSavedPrefix(output: AgentJournalBoundedPayload, text: string) {
  const cut = output.truncated ? output.head.indexOf(capMarker(output.byteLength)) : -1
  return output.head.startsWith(text) || (cut > 0 && text.startsWith(output.head.slice(0, cut)))
}

/** Whether `text` is the whole output a saved cut payload was cut from: same length and digest. */
export function isWholeOfCutOutput(text: string, payload: AgentJournalBoundedPayload): boolean {
  return (
    isCapCut(payload) &&
    text.length >= payload.head.length &&
    Buffer.byteLength(text, 'utf8') === payload.byteLength &&
    digestPayload(text) === payload.digest
  )
}

/** A body rebuilt from a saved cut copy keeps the saved payload, which still names the whole output. */
export function withSavedCutOutput(
  body: AgentJournalItemBody,
  saved: AgentJournalRenderItem | null
): AgentJournalItemBody {
  const kept = saved?.body
  return body.kind === 'tool-call' &&
    kept?.kind === 'tool-call' &&
    kept.output !== undefined &&
    isCapCut(kept.output) &&
    body.output !== undefined &&
    // Rebuilt from the cut copy, or from the whole output it was cut from, of any tool.
    ((!body.output.truncated && body.output.head === kept.output.head) ||
      isWholeOfCutOutput(body.output.head, kept.output))
    ? { ...body, output: kept.output }
    : body
}

type Output = AgentJournalBoundedPayload | undefined
export function lessOutput(a: Output, b: Output) {
  if (!a || !b || a.byteLength <= b.byteLength) {
    return !b
  }
  if (!a.truncated || !a.head || isCapCut(a)) {
    return true
  }
  return Buffer.byteLength(b.head) <= Buffer.byteLength(a.head)
}
