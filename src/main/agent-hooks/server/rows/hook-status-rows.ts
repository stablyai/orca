import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import {
  admitLegacyAgentStatus,
  canAdmitLegacyAgentStatusEntry,
  deleteLegacyAgentStatus,
  type HookListenerState
} from '#shared/agent-hook-listener/listener-state'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '#shared/agent-status/transport/agent-status-legacy-adapter'
import type { EnrichedAgentHookEventPayload } from './status-row-types'

/** The status rows hooks and terminals report per pane; the only place that writes them. */
export class HookStatusRows {
  constructor(readonly state: HookListenerState) {}

  get(paneKey: string): EnrichedAgentHookEventPayload | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main admits enriched rows only; the shared view declares their base event type.
    return this.state.lastStatusByPaneKey.get(paneKey) as EnrichedAgentHookEventPayload | undefined
  }

  has(paneKey: string): boolean {
    return this.state.lastStatusByPaneKey.has(paneKey)
  }

  entries(): Iterable<[string, EnrichedAgentHookEventPayload]> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as in `get`.
    return this.state.lastStatusByPaneKey.entries() as Iterable<
      [string, EnrichedAgentHookEventPayload]
    >
  }

  canWrite(entry: AgentHookEventPayload): boolean {
    return canAdmitLegacyAgentStatusEntry(
      this.state,
      'main-status-update',
      entry,
      AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
    )
  }

  write(
    entry: AgentHookEventPayload,
    cause:
      | 'main-status-update'
      | 'main-status-cleanup'
      | 'main-pane-alias-transfer' = 'main-status-update'
  ): boolean {
    return admitLegacyAgentStatus(this.state, cause, entry, AGENT_STATUS_2A_CURRENT_PRODUCER_MODE)
  }

  delete(paneKey: string): void {
    deleteLegacyAgentStatus(this.state, paneKey)
  }
}
