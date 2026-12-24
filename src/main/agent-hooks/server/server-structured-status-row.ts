import { pickParsedAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { EnrichedAgentHookEventPayload } from './server-types'

/** Canonical rows supply legacy fanout without retaining a writable pane copy. */
export function structuredStatusLegacyEvent(
  row: AgentStatusIpcPayload
): EnrichedAgentHookEventPayload {
  return {
    paneKey: row.paneKey,
    tabId: row.tabId,
    worktreeId: row.worktreeId,
    connectionId: row.connectionId,
    receivedAt: row.receivedAt,
    stateStartedAt: row.stateStartedAt,
    ...(row.visibleStateStartedAt !== undefined
      ? { visibleStateStartedAt: row.visibleStateStartedAt }
      : {}),
    evidenceObservedAt: row.evidenceObservedAt,
    structuredHost: row.structuredHost,
    launchToken: row.launchToken,
    terminalHandle: row.terminalHandle,
    promptInteractionKey: row.promptInteractionKey,
    ...(row.providerSession ? { providerSession: row.providerSession } : {}),
    ...(row.observation ? { observation: row.observation } : {}),
    payload: pickParsedAgentStatusPayload(row)
  }
}
