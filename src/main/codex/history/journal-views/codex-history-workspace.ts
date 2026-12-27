import type { JournalLifecycleIdentityMutationInput } from '../../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import type { CodexHistoryHelper, RestoredHelperReplies } from './codex-history-helper-import'
import { isDeepStrictEqual } from 'node:util'
import { JOURNAL_TOOL_OUTPUT_CAP_BYTES } from '../../../native-chat/agent-session-journal/output/journal-tool-output-cap'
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
              status: {
                success: 'completed',
                failure: 'failed',
                cancellation: 'interrupted',
                superseded: undefined
              }[body.outcome]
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

// Live command identities omit the turn. Only equivalent completed calls can share a new row.
export function trackHelperCommands(
  helper: CodexHistoryHelper,
  reads: RestoredHelperReplies['reads']
) {
  const imported = new Map<string, number>()
  type Command = Extract<JournalLifecycleIdentityMutationInput, { kind: 'item' }>
  const seen = new Map<string, AgentJournalItemBody | null>()
  const lengths = new Map<string, number>()
  let ambiguous = false,
    repeated = false
  return {
    add(key: string, item: Command, command: boolean) {
      const { body, identity } = item
      if (identity.provider === 'codex' && body.kind === 'message') {
        const { turnId, ordinal } = identity
        imported.set(turnId, Math.max(imported.get(turnId) ?? -1, ordinal))
      }
      let metadata: AgentJournalItemBody | null = null
      if (
        command &&
        body.kind === 'tool-call' &&
        body.state !== 'running' &&
        body.output &&
        !body.output.truncated &&
        body.output.byteLength <= JOURNAL_TOOL_OUTPUT_CAP_BYTES
      ) {
        metadata = {
          ...body,
          output: undefined,
          durationMs: undefined,
          codexHelperTurnId: undefined
        }
        if (body.exitCode != null) {
          lengths.set(key, body.output.head.length)
        }
      }
      if (seen.has(key)) {
        repeated = true
        ambiguous ||= !metadata || !isDeepStrictEqual(seen.get(key), metadata)
      } else {
        seen.set(key, metadata)
      }
    },
    validate() {
      // Discover descendants even if the parent ultimately needs snapshot recovery.
      if (ambiguous || (repeated && helper.unorderedCommand)) {
        throw new Error('ambiguous-helper-identity')
      }
      if (repeated) {
        helper.onReusedCommand?.(helper.order, {
          commands: lengths,
          replies: new Map(),
          imported,
          saved: helper.replySlots,
          reads
        })
      }
    }
  }
}
