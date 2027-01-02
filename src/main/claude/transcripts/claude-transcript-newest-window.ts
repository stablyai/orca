import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  claudeTranscriptAssistantIdentities,
  isSavedClaudeReply
} from './claude-reused-message-ids'
import { HISTORY_CATCH_UP_MAX_OPERATIONS } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import {
  claudeTranscriptPromptUuids,
  type ClaudeTranscriptItemReader,
  type ClaudeTranscriptRowKeys
} from './claude-transcript-item-reader'
import { isClaudeTranscriptRootPrompt } from './claude-transcript-root-prompt'
import { isClaudeDeliveredTurnStart } from './claude-delivered-message'
import { claudeTranscriptRowFrame } from './claude-local-command-reply'
import { claudeInterruptedMessageId } from '../../native-chat/transcript-decoding/transcript-turn-markers'
import {
  claudeRecord,
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'

/** Half the saved items one catch-up may depend on: importing the window again, with each prompt's
 *  turn, stays under that cap, so a window that landed but whose leaf wasn't saved still lands. */
const CLAUDE_TRANSCRIPT_WINDOW_MAX_KEYS = HISTORY_CATCH_UP_MAX_OPERATIONS / 2

/** The newest whole turns of a main chain (oldest first) that one catch-up can import. */
export function newestClaudeTranscriptWindow(
  rows: readonly Record<string, unknown>[],
  rowKeys: ClaudeTranscriptRowKeys
): Record<string, unknown>[] {
  const keys = new Set<string>()
  let start = rows.length
  while (start > 0) {
    const held = keys.size
    for (const key of rowKeys.get(rows[start - 1]) ?? []) {
      keys.add(key)
    }
    // The newest row with items stays even alone past the cap, so none is skipped unseen.
    if (held > 0 && keys.size > CLAUDE_TRANSCRIPT_WINDOW_MAX_KEYS) {
      break
    }
    start -= 1
  }
  // A turn too large for the window alone is shown from where the window starts.
  const prompt = rows.findIndex((row, index) => index >= start && isClaudeTranscriptRootPrompt(row))
  return rows.slice(prompt === -1 ? start : prompt)
}

/** Imported rows land below every saved one, so a window starts at the newest turn the chat holds. */
export function claudeTranscriptWindowFromHeldTurn(
  rows: readonly Record<string, unknown>[],
  items: Pick<ClaudeTranscriptItemReader, 'peek' | 'localPrompt'>,
  rowKeys: ClaudeTranscriptRowKeys
): readonly Record<string, unknown>[] {
  const held = rows.findLastIndex(
    (row) =>
      rowKeys.get(row)?.some((key) => {
        const item = items.peek(key)
        return item && !isOtherReply(row, key, item.body)
      }) || claudeTranscriptPromptUuids(row).some((uuid) => items.localPrompt(uuid))
  )
  const start = turnStart(rows, held)
  return start === -1 ? rows : rows.slice(start)
}

/** Whether the item saved under `key` is another reply's: its source block, under a reused id. */
function isOtherReply(
  row: Record<string, unknown>,
  key: string,
  saved: AgentJournalItemBody
): boolean {
  const frame = row.type === 'assistant' ? claudeTranscriptRowFrame(row) : null
  const envelope = frame && readClaudeMessageEnvelope(frame)
  const source = envelope && claudeTranscriptAssistantIdentities(envelope, row).source
  return !!source && agentJournalItemKey(source) === key && !isSavedClaudeReply(saved, envelope)
}

/** Where the import plan starts the turn of the row at `index`: its prompt, a hidden delivery
 *  that joined no open call, or what follows the last turn's end; -1 when that is before `rows`. */
function turnStart(rows: readonly Record<string, unknown>[], index: number): number {
  let delivery = -1
  const results = new Set<string>()
  for (let at = index; at >= 0; at -= 1) {
    const row = rows[at]
    if (isClaudeTranscriptRootPrompt(row)) {
      return delivery === -1 ? at : delivery
    }
    if (row.type === 'system' && row.subtype === 'turn_duration') {
      return delivery === -1 ? at + 1 : delivery
    }
    if (delivery === -1) {
      if (isClaudeDeliveredTurnStart(row)) {
        delivery = at
        results.clear()
      }
      continue
    }
    const frame = claudeTranscriptRowFrame(row)
    const envelope = frame && readClaudeMessageEnvelope(frame)
    if (!envelope) {
      continue
    }
    if (claudeToolUses(envelope).some((tool) => !results.has(tool.id))) {
      // Still open when the delivery came, so the delivery joined this turn.
      delivery = -1
    } else if (
      ['end_turn', 'stop_sequence'].includes(String(claudeRecord(row.message)?.stop_reason)) ||
      claudeInterruptedMessageId(row) !== undefined
    ) {
      return delivery
    }
    for (const result of claudeToolResults(envelope)) {
      results.add(result.toolUseId)
    }
  }
  return delivery
}
