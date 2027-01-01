import type { AgentSessionForkedFrom } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import type { AgentSessionRecordCommand } from './agent-session-record-command'
import type { AgentSessionConversationClear } from './agent-session-conversation-command-record'
import type { AgentSessionRewindRecord } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'

export function createAgentSessionConversationReceipts(
  transactions: Pick<AgentSessionStoreTransactions, 'mutationReceipt'>
) {
  return {
    permission: (sessionId: string, fence: number, permissionMode: string, now: number) =>
      transactions.mutationReceipt({
        kind: 'record',
        sessionId,
        command: { kind: 'options', args: { sessionId, fence, permissionMode, now } }
      }),
    providerHandle: (
      sessionId: string,
      command: Extract<AgentSessionRecordCommand, { kind: 'provider-handle' }>
    ) => transactions.mutationReceipt({ kind: 'record', sessionId, command }),
    forkBoundary: (sessionId: string, forkedFrom: AgentSessionForkedFrom) =>
      transactions.mutationReceipt({ kind: 'fork-boundary', sessionId, forkedFrom }),
    clear: (
      clear: () => AgentSessionConversationClear,
      operation: { callerKey: string; operationId: string }
    ) => transactions.mutationReceipt(() => ({ kind: 'clear', clear: clear(), operation })),
    rewind: (sessionId: string, fence: number, rewind: AgentSessionRewindRecord) =>
      transactions.mutationReceipt({ kind: 'rewind-complete', sessionId, fence, rewind })
  }
}
