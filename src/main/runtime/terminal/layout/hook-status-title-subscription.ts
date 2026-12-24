import { mainAgentState } from '../../../../shared/agent-status/lifecycle/main-agent-status'
import { toAgentStatusIpcPayload } from '../../../agent-hooks/server/server-status-identity'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/server-types'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

/** Main titles agent tabs from each status its hook server accepts, with or without a window. */
export function subscribeHookStatusTitles(
  server: {
    subscribeEnrichedStatus(listener: (row: EnrichedAgentHookEventPayload) => void): () => void
  },
  runtime: {
    recordHookStatusTitle(row: AgentStatusIpcPayload): void
    recordHookPromptTurnStart?(
      paneKey: string,
      terminalHandle: string | undefined,
      workingStartedAt: number
    ): void
  }
): () => void {
  // Main derives pane titles from hook status updates.
  return server.subscribeEnrichedStatus((enriched) => {
    const workingStartedAt = extractHookPromptTurnStart(enriched)
    if (workingStartedAt !== null) {
      runtime.recordHookPromptTurnStart?.(
        enriched.paneKey,
        enriched.terminalHandle,
        workingStartedAt
      )
    }
    runtime.recordHookStatusTitle(toAgentStatusIpcPayload(enriched))
  })
}

function extractHookPromptTurnStart(enriched: EnrichedAgentHookEventPayload): number | null {
  if (
    enriched.isReplay ||
    enriched.programStatusOnly ||
    enriched.identityOnly ||
    enriched.restoredUnconfirmed ||
    enriched.providerSessionOnly ||
    enriched.structuredHost ||
    !enriched.payload.state
  ) {
    return null
  }
  if (
    mainAgentState({
      state: enriched.payload.state,
      mainAgent: enriched.payload.mainAgent
    }) !== 'working'
  ) {
    return null
  }
  const workingStartedAt = enriched.payload.mainAgent?.stateStartedAt ?? enriched.stateStartedAt
  return typeof workingStartedAt === 'number' &&
    Number.isFinite(workingStartedAt) &&
    workingStartedAt > 0
    ? workingStartedAt
    : null
}
