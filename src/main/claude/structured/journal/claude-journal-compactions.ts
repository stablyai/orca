import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import type { ClaudeMessageJournalContext } from './claude-message-journaling'
import { claudeText } from './claude-structured-item-translation'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentSessionCompactionRoot } from '../../../../shared/agent-session/journal/agent-journal-status-item-fields'

export function claudeCompactionIdentity(
  message: Record<string, unknown>
): Extract<AgentJournalItemIdentity, { provider: 'claude' }> | null {
  const sessionId = claudeText(message.session_id)
  const uuid = claudeText(message.uuid)
  return message.type === 'system' &&
    message.subtype === 'compact_boundary' &&
    isRootClaudeFrame(message) &&
    sessionId &&
    uuid
    ? { provider: 'claude', sessionId, uuid }
    : null
}

export function journalClaudeCompaction(
  { sink, turn }: Pick<ClaudeMessageJournalContext, 'sink' | 'turn'>,
  message: Record<string, unknown>,
  observedAt: number
): boolean {
  if (message.type !== 'system' || message.subtype !== 'compact_boundary') {
    return false
  }
  const identity = claudeCompactionIdentity(message)
  if (identity) {
    // The command's visible result waits for settlement; its confirmed boundary survives exit.
    sink.appendItem(
      identity,
      {
        kind: 'status',
        text: 'Context compacted',
        presentation: 'compaction',
        compactionEvidence: {
          root: agentSessionCompactionRoot('claude', identity.sessionId),
          ...(turn.command ? { evidenceOnly: true } : {})
        }
      },
      { turnScope: turn.turnScope, observedAt, lifecycle: true }
    )
    if (!turn.command) {
      sink.publish()
    }
  }
  return true
}
