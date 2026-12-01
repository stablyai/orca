// How a subagent's view ends: only a completed subagent gets a reply; anything else says why it has none.

import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../../shared/native-chat/native-chat-types'
import {
  NATIVE_CHAT_SUBAGENT_FAILURE_PRESENTATION,
  NATIVE_CHAT_SUBAGENT_RESULT_PRESENTATION,
  normalizeSubagentState
} from '../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import type { NativeChatSubagentHandoff } from './native-chat-subagent-handoff'
import type { NativeChatSubagentHistory } from './native-chat-subagent-history'

export { NATIVE_CHAT_SUBAGENT_FAILURE_PRESENTATION, NATIVE_CHAT_SUBAGENT_RESULT_PRESENTATION }

export function isNativeChatSubagentEndingPresentation(presentation: string | undefined): boolean {
  return (
    presentation === NATIVE_CHAT_SUBAGENT_RESULT_PRESENTATION ||
    presentation === NATIVE_CHAT_SUBAGENT_FAILURE_PRESENTATION
  )
}

/** A quiet line in the transcript's notice style. */
export type NativeChatSubagentAside = 'no-steps' | 'cleared' | 'stopped' | 'no-reply'

export type NativeChatSubagentEnding =
  | { kind: 'reply'; text: string }
  | { kind: 'error'; text: string }
  | { kind: 'aside'; aside: NativeChatSubagentAside }
  | null

function words(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Codex's last own message is its reply; the roster's clipped copy of it counts as the same, a shorter own message does not. */
function rowsEndWith(rows: readonly NativeChatMessage[], reply: string): boolean {
  const last = rows.findLast((row) => row.role === 'assistant')
  const said = words(
    last?.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n') ?? ''
  )
  const replied = words(reply)
  return said.length > 0 && said.startsWith(replied)
}

/** A child's verified report is among its own rows, marked with the reply presentation; its
 *  host writes one only for the run whose success it read. */
function rowsHoldReport(rows: readonly NativeChatMessage[]): boolean {
  return rows.some(
    (row) =>
      row.role === 'assistant' &&
      row.blocks.some(
        (block) =>
          block.type === 'text' && block.presentation === NATIVE_CHAT_SUBAGENT_RESULT_PRESENTATION
      )
  )
}

export function nativeChatSubagentEnding({
  entry,
  handoff,
  rows,
  history
}: {
  entry: NativeChatSubagentEntry | undefined
  handoff: NativeChatSubagentHandoff | null
  /** The subagent's own rows. */
  rows: readonly NativeChatMessage[]
  history: NativeChatSubagentHistory
}): NativeChatSubagentEnding {
  if (rows.length === 0 && history === 'cleared') {
    return { kind: 'aside', aside: 'cleared' }
  }
  const state = entry === undefined ? null : normalizeSubagentState(entry.state)
  switch (state) {
    case 'completed': {
      const reply = handoff?.reply ?? entry?.lastMessage?.trim()
      if (reply ? rowsEndWith(rows, reply) : rowsHoldReport(rows)) {
        return null
      }
      return reply ? { kind: 'reply', text: reply } : { kind: 'aside', aside: 'no-reply' }
    }
    case 'failed': {
      const error = handoff?.error ?? entry?.lastMessage?.trim()
      return error ? { kind: 'error', text: error } : { kind: 'aside', aside: 'no-reply' }
    }
    case 'stopped':
      return { kind: 'aside', aside: 'stopped' }
    case 'unverifiable':
      return { kind: 'aside', aside: 'no-reply' }
    case 'working':
    case 'idle':
    case null:
      return rows.length === 0 ? { kind: 'aside', aside: 'no-steps' } : null
  }
}

/** The ending as the view's last row: the reply and error under their headings, the rest as notices. */
export function nativeChatSubagentEndingMessage(
  agentId: string,
  ending: Exclude<NativeChatSubagentEnding, null>,
  asideText: string,
  settledAt: number | undefined
): NativeChatMessage {
  const base = {
    id: `subagent-ending:${agentId}`,
    timestamp: settledAt ?? null,
    source: 'transcript'
  } as const
  switch (ending.kind) {
    case 'reply':
      return {
        ...base,
        role: 'system',
        blocks: [
          {
            type: 'text',
            text: ending.text,
            presentation: NATIVE_CHAT_SUBAGENT_RESULT_PRESENTATION
          }
        ]
      }
    case 'error':
      return {
        ...base,
        role: 'system',
        blocks: [
          {
            type: 'text',
            text: ending.text,
            tone: 'error',
            presentation: NATIVE_CHAT_SUBAGENT_FAILURE_PRESENTATION
          }
        ]
      }
    case 'aside':
      return { ...base, role: 'system', blocks: [{ type: 'text', text: asideText }] }
  }
}

const ASIDES = [
  'no-steps',
  'cleared',
  'stopped',
  'no-reply'
] as const satisfies readonly NativeChatSubagentAside[]

/** An ending as a string, so a view can keep one ending row while the result is the same. */
export function nativeChatSubagentEndingKey(ending: NativeChatSubagentEnding): string {
  return ending === null
    ? ''
    : ending.kind === 'aside'
      ? `aside\n${ending.aside}`
      : `${ending.kind}\n${ending.text}`
}

export function nativeChatSubagentEndingFromKey(key: string): NativeChatSubagentEnding {
  const at = key.indexOf('\n')
  const kind = key.slice(0, at)
  const rest = key.slice(at + 1)
  if (kind === 'reply' || kind === 'error') {
    return { kind, text: rest }
  }
  const aside = ASIDES.find((candidate) => candidate === rest)
  return kind === 'aside' && aside ? { kind, aside } : null
}
