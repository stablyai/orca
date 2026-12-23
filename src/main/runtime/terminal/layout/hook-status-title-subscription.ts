import { toAgentStatusIpcPayload } from '../../../agent-hooks/server/server-status-identity'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/server-types'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

/** Main titles agent tabs from each status its hook server accepts, with or without a window. */
export function subscribeHookStatusTitles(
  server: {
    subscribeEnrichedStatus(listener: (row: EnrichedAgentHookEventPayload) => void): () => void
  },
  runtime: { recordHookStatusTitle(row: AgentStatusIpcPayload): void }
): () => void {
  // Main derives pane titles from hook status updates.
  return server.subscribeEnrichedStatus((enriched) =>
    runtime.recordHookStatusTitle(toAgentStatusIpcPayload(enriched))
  )
}
