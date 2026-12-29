import { readClaudeMessageEnvelope } from '../structured/journal/claude-structured-item-translation'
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
