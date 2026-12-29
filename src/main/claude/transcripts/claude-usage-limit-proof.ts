import {
  claudeRecord,
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeInterruptedMessageId } from '../../native-chat/transcript-decoding/transcript-turn-markers'
import { isClaudeDeliveredTurnStart } from './claude-delivered-message'
import { claudeTranscriptRowFrame } from './claude-local-command-reply'
import { isRecoverableClaudeBoundary } from './claude-transcript-compaction-recovery'
import { claudeTranscriptPrompt } from './claude-transcript-prompt'
import {
  createClaudeRunningTurnTracker,
  type ClaudeTranscriptTurnEnd
} from './claude-transcript-turn-end'

export function scanClaudeUsageLimitProof(
  rows: readonly Record<string, unknown>[],
  sid: string,
  match: (uuid: string) => boolean,
  check?: () => void,
  signal?: AbortSignal
): ClaudeTranscriptTurnEnd | null {
  const tr = createClaudeRunningTurnTracker(false)
  // Mirror claude-transcript-import-plan.ts: a delivery joins an open call's turn, else opens its own.
  const openCalls = new Set<string>()
  for (const row of rows) {
    check?.()
    signal?.throwIfAborted()
    const f = row.isSidechain === true ? null : claudeTranscriptRowFrame(row)
    const env = f ? readClaudeMessageEnvelope(f) : null
    if (env) {
      if (
        ['end_turn', 'stop_sequence'].includes(String(claudeRecord(row.message)?.stop_reason)) ||
        claudeInterruptedMessageId(row) !== undefined
      ) {
        openCalls.clear()
      }
      for (const tool of claudeToolUses(env)) {
        openCalls.add(tool.id)
      }
      for (const result of claudeToolResults(env)) {
        openCalls.delete(result.toolUseId)
      }
    }
    const q = row.type === 'attachment'
    const ok = Boolean(f && (env || q || isRecoverableClaudeBoundary(row)))
    const p = ok ? claudeTranscriptPrompt(row, env, sid) : null
    if (!ok && row.type === 'system' && row.subtype === 'turn_duration') {
      openCalls.clear()
    }
    if (p && !p.ignored) {
      if (p.imageOnlyPrompt || (p.decoded && !p.continuesTurn)) {
        openCalls.clear()
        tr.setInTurn(match(String(row.uuid)))
      } else if (
        !p.decoded &&
        (p.internalTurnStart || (openCalls.size === 0 && isClaudeDeliveredTurnStart(row)))
      ) {
        tr.setInTurn(false)
      } else {
        const ts = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
        tr.onRow(row, ts > 0 ? ts : undefined, !p.decoded, f!)
      }
    }
  }
  return tr.end()
}
