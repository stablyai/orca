import { claudeTranscriptPrompt } from './claude-transcript-prompt'
import { readClaudeMessageEnvelope } from '../structured/journal/claude-structured-item-translation'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { createClaudeTranscriptItemReader } from './claude-transcript-item-reader'

/** Attachments/queued steer and tool results continue the existing root. */
export function isClaudeTranscriptRootPrompt(row: Record<string, unknown>): boolean {
  if (row.type !== 'user' || row.isSidechain === true || row.parent_tool_use_id != null) {
    return false
  }
  const envelope = readClaudeMessageEnvelope({
    ...row,
    session_id: row.sessionId,
    parent_tool_use_id: null
  })
  const { decoded, ignored, internalTurnStart } = claudeTranscriptPrompt(
    row,
    envelope,
    String(row.sessionId)
  )
  return !ignored && (internalTurnStart || decoded?.role === 'user')
}

export function matchesClaudeRunningPrompt(
  items: Pick<
    Awaited<ReturnType<typeof createClaudeTranscriptItemReader>>,
    'saved' | 'localPrompt'
  >,
  row: Record<string, unknown>,
  providerSessionId: string,
  userItemId: string | undefined
): boolean {
  if (!userItemId || typeof row.uuid !== 'string' || row.sessionId !== providerSessionId) {
    return false
  }
  const key = agentJournalItemKey({
    provider: 'claude',
    sessionId: providerSessionId,
    uuid: row.uuid
  })
  return (
    key === userItemId || (items.saved(key) ?? items.localPrompt(row.uuid))?.itemId === userItemId
  )
}
