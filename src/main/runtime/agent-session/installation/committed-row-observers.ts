import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type { StructuredAgentSessionHostDeps } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { createChatToolPluginHooks } from '../../../plugins/hooks/chat-tool-plugin-hooks'
import { observePRWatchCommittedRows } from '../lifecycle/pr-watch-runtime'

/** What watches every chat's committed rows: PR watching and other agents' tool-call hooks. */
export function committedRowObservers(
  store: Pick<AgentSessionRecordStore, 'getRecord'>
): NonNullable<StructuredAgentSessionHostDeps['observeCommittedRows']> {
  const chatToolHooks = createChatToolPluginHooks((sessionId) => store.getRecord(sessionId) ?? null)
  return (sessionId, journal, rows) => {
    observePRWatchCommittedRows(sessionId, journal, rows)
    chatToolHooks.observe(sessionId, rows)
  }
}
