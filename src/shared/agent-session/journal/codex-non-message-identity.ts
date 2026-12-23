import type { AgentJournalItemIdentity } from './agent-session-journal-identity'

export function codexNonMessageIdentity(
  threadId: string,
  turnId: string | null,
  itemId: string,
  historyImport?: true
): AgentJournalItemIdentity {
  return {
    provider: 'orca',
    clientMessageId: historyImport
      ? `codex-history-item:${JSON.stringify([1, threadId, turnId, itemId])}`
      : `codex-item:${threadId}:${itemId}`
  }
}
