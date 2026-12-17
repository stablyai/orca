import {
  claudeRecord,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeTranscriptRowFrame } from './claude-local-command-reply'
import { isRecoverableClaudeBoundary } from './claude-transcript-compaction-recovery'
import { claudeTranscriptPrompt } from './claude-transcript-prompt'
import {
  ClaudeUsageLimits,
  type ClaudeUsageLimitRow
} from '../structured/journal/claude-usage-limits'
import {
  claudeMessageWithoutSyntheticText,
  isClaudeTranscriptErrorRow
} from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-synthetic-message'

export { isClaudeTranscriptErrorRow }

/** Where Claude's transcript shows a turn over: its time, outcome, and Claude's own measure when written. */
export type ClaudeTranscriptTurnEnd = {
  at?: number
  durationMs?: number
  outcome?: 'success' | 'failure'
  limitRow?: ClaudeUsageLimitRow
}

/** A final reply's text, which ends a turn where Claude wrote no turn-duration row (most of its
 *  transcripts); a thinking line with the same stop reason can still be followed by more, and an
 *  auth/API error or synthetic repair frame never finishes a turn as a success. */
export function isClaudeTranscriptFinalReply(row: Record<string, unknown>): boolean {
  if (row.type !== 'assistant' || isClaudeTranscriptErrorRow(row)) {
    return false
  }
  const stripped = claudeMessageWithoutSyntheticText(row)
  if (!stripped) {
    return false
  }
  const message = claudeRecord(stripped.message)
  const content = Array.isArray(message?.content) ? message.content : []
  return (
    ['end_turn', 'stop_sequence'].includes(String(message?.stop_reason)) &&
    content.some((part) => claudeRecord(part)?.type === 'text') &&
    !content.some((part) => claudeRecord(part)?.type === 'tool_use')
  )
}

/** Tracks whether rows in the running turn ended it cleanly or with a classified usage-limit failure. */
export function createClaudeRunningTurnTracker(initiallyInTurn: boolean) {
  let inTurn = initiallyInTurn
  let failed = false
  let end: ClaudeTranscriptTurnEnd | null = null
  const limits = new ClaudeUsageLimits()
  return {
    setInTurn: (active: boolean) => {
      inTurn = active
      failed = false
      if (active) {
        end = null
      }
    },
    onTurnDuration: (row: Record<string, unknown>, at: number | undefined) => {
      if (inTurn && !failed) {
        const { durationMs } = row
        end = {
          ...(at === undefined ? {} : { at }),
          ...(typeof durationMs === 'number' && durationMs >= 0 ? { durationMs } : {})
        }
      }
    },
    onRow: (
      row: Record<string, unknown>,
      at: number | undefined,
      canEnd: boolean,
      frame?: Record<string, unknown>
    ) => {
      if (!inTurn) {
        return
      }
      const message = frame ?? row
      if (at !== undefined) {
        limits.observe(message, at)
      }
      if (canEnd && isClaudeTranscriptErrorRow(row)) {
        const limit =
          at !== undefined && row.parent_tool_use_id == null ? limits.assistant(message, at) : null
        failed = true
        end = limit ? { outcome: 'failure', at, limitRow: limit } : null
        return
      }
      const ended = canEnd && isClaudeTranscriptFinalReply(row)
      if (ended) {
        failed = false
      }
      end = ended ? (at === undefined ? {} : { at }) : null
    },
    end: () => end
  }
}

export function scanClaudeUsageLimitProof(
  rows: readonly Record<string, unknown>[],
  sid: string,
  match: (uuid: string) => boolean,
  check?: () => void,
  signal?: AbortSignal
): ClaudeTranscriptTurnEnd | null {
  const tr = createClaudeRunningTurnTracker(false)
  for (const row of rows) {
    check?.()
    signal?.throwIfAborted()
    const f = row.isSidechain === true ? null : claudeTranscriptRowFrame(row)
    const env = f ? readClaudeMessageEnvelope(f) : null
    const q = row.type === 'attachment'
    const ok = Boolean(f && (env || q || isRecoverableClaudeBoundary(row)))
    const p = ok ? claudeTranscriptPrompt(row, env, sid) : null
    if (p && !p.ignored) {
      if (p.decoded && !q) {
        tr.setInTurn(match(p.decoded.id))
      } else if (!p.decoded && p.internalTurnStart) {
        tr.setInTurn(false)
      } else {
        const ts = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
        tr.onRow(row, ts > 0 ? ts : undefined, !p.decoded, f!)
      }
    }
  }
  return tr.end()
}
