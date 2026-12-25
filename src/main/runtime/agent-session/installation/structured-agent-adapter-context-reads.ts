import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import type { SavedProviderTurnReads } from '../../../native-chat/agent-session-journal/chat-reads/journal-provider-turn-saved'
import type { StructuredAgentAdapterContext } from './structured-agent-runtime-registration-types'

export function savedProviderTurns(context: StructuredAgentAdapterContext): SavedProviderTurnReads {
  const { readers } = context.journalDatabase
  return {
    hasProviderTurn: (sessionId, nativeId, sinceFence) =>
      journalSqlReads(readers, sessionId).hasProviderTurn(nativeId, sinceFence),
    hasRecordedItem: (sessionId, itemId) =>
      journalSqlReads(readers, sessionId).hasRecordedItem(itemId)
  }
}

export function optionalBackgroundCompaction(backgroundCompaction?: () => boolean): {
  backgroundCompaction?: () => boolean
} {
  return backgroundCompaction ? { backgroundCompaction } : {}
}
