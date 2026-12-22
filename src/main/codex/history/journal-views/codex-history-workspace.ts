import { setImmediate } from 'node:timers/promises'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalTurnItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readCodexJournalRecord } from '../../structured/journal/codex-structured-journal-translation-values'

export function savedTurnFacts(
  saved: AgentJournalRenderItem | null,
  settling: boolean
): Record<string, unknown> {
  const body = saved?.body
  return body?.kind !== 'turn'
    ? {}
    : {
        ...(body.outcome
          ? {
              status: { success: 'completed', failure: 'failed', cancellation: 'interrupted' }[
                body.outcome
              ]
            }
          : body.state === 'interrupted'
            ? { status: 'interrupted' }
            : {}),
        ...(body.startedAt !== undefined && !(settling && body.state === 'running')
          ? { startedAt: body.startedAt / 1000 }
          : {}),
        ...(body.completedAt !== undefined ? { completedAt: body.completedAt / 1000 } : {}),
        ...(body.durationMs !== undefined ? { durationMs: body.durationMs } : {})
      }
}

/** Count newly retained semantics/metadata; an existing saved payload remains journal-owned. */
export function retainedSize(value: unknown, saved: AgentJournalRenderItem | null): number {
  const body = saved?.body
  // The journal's own text, whole or the cut copy catch-up holds in place of a whole output.
  const borrowed = body?.kind === 'tool-call' && body.output ? body.output.head : undefined
  const savedValues = new Set<unknown>()
  if (body?.kind === 'tool-call') {
    savedValues.add(body.input)
    for (const value of Object.values(readCodexJournalRecord(body.input))) {
      savedValues.add(value)
    }
  } else if (body?.kind === 'message') {
    for (const block of body.blocks) {
      if (block.type === 'text') {
        savedValues.add(block.text)
      }
      if (block.type === 'image-ref') {
        savedValues.add(block.path)
        savedValues.add(block.url)
      }
    }
  }
  const measure = (entry: unknown): number => {
    if (entry === undefined) {
      return 0
    }
    if (
      borrowed !== undefined &&
      (entry === borrowed ||
        // A helper's message held as its part of the cut copy, which ends the saved text.
        (typeof entry === 'string' && entry.length > 1024 && borrowed.endsWith(entry)))
    ) {
      return 8
    }
    if (savedValues.has(entry)) {
      return 8
    }
    if (entry === null || typeof entry !== 'object') {
      return Buffer.byteLength(JSON.stringify(entry), 'utf8')
    }
    if (Array.isArray(entry)) {
      return 2 + entry.reduce((sum, part) => sum + measure(part) + 1, 0)
    }
    return (
      2 +
      Object.entries(entry).reduce(
        (sum, [key, part]) => sum + Buffer.byteLength(JSON.stringify(key)) + 2 + measure(part),
        0
      )
    )
  }
  return measure(value)
}

/** A turn row rebuilt from history keeps the timing, outcome and prompt its saved row holds. */
export function withSavedTurnTiming(
  body: AgentJournalTurnItem,
  saved: AgentJournalItemBody | undefined
): void {
  if (saved?.kind !== 'turn') {
    return
  }
  for (const key of [
    'startedAt',
    'requestedAt',
    'completedAt',
    'durationMs',
    'outcome',
    'userItemId'
  ] as const) {
    if (saved[key] !== undefined) {
      Object.assign(body, { [key]: saved[key] })
    }
  }
  if (saved.state === 'interrupted') {
    body.state = saved.state
  }
}

// The restore budget charges JSON escapes. Only measure them when the worst case might not fit.
export async function fitsHistoryOutputBudget(
  text: string,
  remaining: number,
  check: () => void
): Promise<boolean> {
  remaining -= 2
  if (text.length * 6 <= remaining) {
    return true
  }
  for (let offset = 0; offset < text.length;) {
    await setImmediate()
    check()
    const part = sliceAtCodeUnitLimit(text.slice(offset), 64 * 1024)
    remaining -= Buffer.byteLength(JSON.stringify(part)) - 2
    if (remaining < 0) {
      return false
    }
    offset += part.length
  }
  return true
}
