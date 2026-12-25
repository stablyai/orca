import type { HookTransportInterferenceReport } from '#shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type { AgentStatusClearIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { ListenerSet } from './listener-set'
import type {
  AgentHookProviderSessionIdentity,
  AgentHookStatusChangeEntry,
  AgentHookStatusFreshnessObservation,
  AgentHookStatusRowMutation,
  EnrichedAgentHookEventPayload,
  ServerAgentStatusListener,
  ServerStatusLineListener
} from './server-types'

/** Everyone the hook server tells: the window's single slots, and subscribers that also work under
 *  headless serve and survive window teardown. */
export class StatusSubscribers {
  agentStatus: ServerAgentStatusListener = null
  claudeStatusLine: ServerStatusLineListener = null
  startupPromptClaim: ((body: unknown) => boolean | 'pending') | null = null
  clearStartupPromptClaims: (() => void) | null = null
  paneStatusCleared: ((clear: AgentStatusClearIpcPayload) => void) | null = null
  transportInterference: ((report: HookTransportInterferenceReport) => void) | null = null

  readonly paneClears = new ListenerSet<AgentStatusClearIpcPayload>('pane-status-clear')
  readonly drops = new ListenerSet<string>('status-drop')
  readonly changes = new ListenerSet<AgentHookStatusChangeEntry[]>('status-change')
  readonly freshness = new ListenerSet<AgentHookStatusFreshnessObservation>('status-freshness')
  readonly providerSessions = new ListenerSet<AgentHookProviderSessionIdentity[]>(
    'provider-session'
  )
  readonly rowMutations = new ListenerSet<AgentHookStatusRowMutation>('status-row mutation')
  /** Enriched changes only; no replay. */
  readonly enriched = new ListenerSet<EnrichedAgentHookEventPayload>('enriched status')

  emitStatus(row: EnrichedAgentHookEventPayload): void {
    this.agentStatus?.(row)
    this.enriched.emit(row)
  }

  emitPaneCleared(clear: AgentStatusClearIpcPayload): void {
    this.paneStatusCleared?.(clear)
    this.paneClears.emit(clear)
  }

  releaseSlots(): void {
    this.agentStatus = null
    this.claudeStatusLine = null
    this.clearStartupPromptClaims?.()
    this.clearStartupPromptClaims = null
    this.startupPromptClaim = null
    this.paneStatusCleared = null
    this.transportInterference = null
  }

  clear(): void {
    this.paneClears.clear()
    this.drops.clear()
    this.changes.clear()
    this.freshness.clear()
    this.providerSessions.clear()
    this.enriched.clear()
    this.rowMutations.clear()
  }
}
