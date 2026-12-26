import { toAgentStatusIpcPayload } from '../../../agent-hooks/server/rows/status-ipc-payload'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/rows/status-row-types'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

/** Main titles agent tabs from each status its hook server accepts, with or without a window. */
export function subscribeHookStatusTitles(
  server: {
    subscribeEnrichedStatus(listener: (row: EnrichedAgentHookEventPayload) => void): () => void
  },
  titles: { noteStatus(row: AgentStatusIpcPayload): void }
): () => void {
  // Main derives pane titles from hook status updates.
  return server.subscribeEnrichedStatus((enriched) =>
    titles.noteStatus(toAgentStatusIpcPayload(enriched))
  )
}
