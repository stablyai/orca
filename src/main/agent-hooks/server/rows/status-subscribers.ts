import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import type { HookTransportInterferenceReport } from '#shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type { AgentStatusClearIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusState } from '#shared/agent-status/contracts/agent-status-types'
import type { ClaudeStatusLineRateLimits } from '#shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { AgentHookLateStage } from '#shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import type { CodexTerminalUsage } from '../turns/codex-terminal-usage'
import { ListenerSet } from './listener-set'
import type { EnrichedAgentHookEventPayload } from './status-row-types'

export type LateHookReport = {
  agent: AgentHookSource
  stage: AgentHookLateStage
}

export type AgentHookStatusFreshnessObservation = {
  paneKey: string
  state: AgentStatusState
  receivedAt: number
  observedInCurrentRuntime: boolean
  worktreeId?: string
  terminalHandle?: string
}

export type AgentHookStatusRowIdentity = {
  providerSession?: EnrichedAgentHookEventPayload['providerSession']
  agentType?: EnrichedAgentHookEventPayload['payload']['agentType']
  paneKey: string
  worktreeId?: string
  terminalHandle?: string
}

export type AgentHookStatusRowMutation = {
  before: AgentHookStatusRowIdentity | null
  after: AgentHookStatusRowIdentity | null
}

export type StatusRowMutationListener = (mutation: AgentHookStatusRowMutation) => void

export type StatusDropListener = (paneKey: string) => void

/** Everyone the hook server tells: the window's single slots, and subscribers that also work under
 *  headless serve and survive window teardown. */
export class StatusSubscribers {
  private agentStatus: ((row: EnrichedAgentHookEventPayload) => void) | null = null
  private claudeStatusLine: ((event: ClaudeStatusLineRateLimits) => void) | null = null
  private codexTerminalUsage: ((usage: CodexTerminalUsage) => void) | null = null
  private startupPromptClaim: ((body: unknown) => boolean | 'pending') | null = null
  private clearStartupPromptClaims: (() => void) | null = null
  private paneStatusCleared: ((clear: AgentStatusClearIpcPayload) => void) | null = null
  private transportInterference: ((report: HookTransportInterferenceReport) => void) | null = null
  private lateHook: ((report: LateHookReport) => void) | null = null

  private readonly paneClears = new ListenerSet<AgentStatusClearIpcPayload>('pane-status-clear')
  readonly drops = new ListenerSet<string>('status-drop')
  readonly freshness = new ListenerSet<AgentHookStatusFreshnessObservation>('status-freshness')
  readonly rowMutations = new ListenerSet<AgentHookStatusRowMutation>('status-row mutation')
  private readonly enriched = new ListenerSet<EnrichedAgentHookEventPayload>('enriched status')

  setAgentStatusListener(listener: StatusSubscribers['agentStatus']): void {
    this.agentStatus = listener
  }

  setClaudeStatusLineListener(listener: StatusSubscribers['claudeStatusLine']): void {
    this.claudeStatusLine = listener
  }

  setCodexTerminalUsageListener(listener: StatusSubscribers['codexTerminalUsage']): void {
    this.codexTerminalUsage = listener
  }

  emitCodexTerminalUsage(usage: CodexTerminalUsage): void {
    this.codexTerminalUsage?.(usage)
  }

  setPaneStatusClearListener(listener: StatusSubscribers['paneStatusCleared']): void {
    this.paneStatusCleared = listener
  }

  setTransportInterferenceListener(listener: StatusSubscribers['transportInterference']): void {
    this.transportInterference = listener
  }

  setLateHookListener(listener: StatusSubscribers['lateHook']): void {
    this.lateHook = listener
  }

  setStartupPromptClaimListener(
    listener: (body: unknown) => boolean | 'pending',
    clear: () => void
  ): void {
    this.startupPromptClaim = listener
    this.clearStartupPromptClaims = clear
  }

  /** Enriched changes only; no replay. */
  subscribeEnriched(listener: (row: EnrichedAgentHookEventPayload) => void): () => void {
    return this.enriched.subscribe(listener)
  }

  subscribePaneClears(listener: (clear: AgentStatusClearIpcPayload) => void): () => void {
    return this.paneClears.subscribe(listener)
  }

  emitStatus(row: EnrichedAgentHookEventPayload): void {
    this.agentStatus?.(row)
    this.enriched.emit(row)
  }

  /** The window alone: nothing about the row changed that other subscribers act on. */
  emitStatusToWindow(row: EnrichedAgentHookEventPayload): void {
    this.agentStatus?.(row)
  }

  emitPaneCleared(clear: AgentStatusClearIpcPayload): void {
    this.paneStatusCleared?.(clear)
    this.paneClears.emit(clear)
  }

  emitPaneClearedToWindow(clear: AgentStatusClearIpcPayload): void {
    this.paneStatusCleared?.(clear)
  }

  emitClaudeStatusLine(event: ClaudeStatusLineRateLimits): void {
    this.claudeStatusLine?.(event)
  }

  emitTransportInterference(report: HookTransportInterferenceReport): void {
    this.transportInterference?.(report)
  }

  emitLateHook(report: LateHookReport): void {
    this.lateHook?.(report)
  }

  claimStartupPrompt(body: unknown): boolean | 'pending' | undefined {
    return this.startupPromptClaim?.(body)
  }

  releaseSlots(): void {
    this.agentStatus = null
    this.claudeStatusLine = null
    this.codexTerminalUsage = null
    this.clearStartupPromptClaims?.()
    this.clearStartupPromptClaims = null
    this.startupPromptClaim = null
    this.paneStatusCleared = null
    this.transportInterference = null
    this.lateHook = null
  }

  clear(): void {
    this.paneClears.clear()
    this.drops.clear()
    this.freshness.clear()
    this.enriched.clear()
    this.rowMutations.clear()
  }
}
