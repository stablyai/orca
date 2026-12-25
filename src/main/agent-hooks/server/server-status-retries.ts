import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import { ClaudeHelperKillPoller } from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-helper-kill-poller'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { firstHookHeardObserver } from '../../telemetry/agent-hook-telemetry'
import { AssistantMessageRetries } from './assistant-message-retries'
import { HookTranscriptPolls } from './hook-transcript-polls'
import { LocalHookAdmission } from './local-hook-admission'
import { AgentHookServerStatusUpdate } from './server-status-update'
import {
  stampReplayedHookTimestamp,
  type EnrichedAgentHookEventPayload,
  type IncomingAgentHookEvent,
  type NormalizedLocalHook
} from './server-types'
import { StopReplyReads } from './stop-reply-reads'
import { TerminalModelWaits } from './terminal-model-waits'

export abstract class AgentHookServerStatusRetries extends AgentHookServerStatusUpdate {
  protected readonly localHooks = new LocalHookAdmission((paneKey) =>
    this.paneKeyAliases.resolve(paneKey)
  )
  protected readonly modelWaits = new TerminalModelWaits(this.state.lastStatusByPaneKey, {
    resolvePaneKey: (paneKey) => this.paneKeyAliases.resolve(paneKey),
    screenCheck: () => this.terminalPaneLifecycle?.modelWaitElapsed
  })
  protected readonly transcriptPolls = new HookTranscriptPolls(this.state, {
    serverOpen: () => this.server !== null,
    statusHooksEnabled: () => this.statusHooksEnabled,
    env: () => this.env,
    localHooks: this.localHooks,
    apply: (event) => this.applyNormalizedStatus(event)
  })
  protected readonly stopReplyReads = new StopReplyReads(this.state, {
    hooksFence: () => {
      const { token, statusHookGeneration: generation } = this
      return () =>
        this.statusHooksEnabled && this.token === token && this.statusHookGeneration === generation
    },
    localHooks: this.localHooks,
    restate: (row) => this.applyRestatedStatus(row)
  })
  private readonly assistantMessageRetries = new AssistantMessageRetries(
    this.state.lastStatusByPaneKey,
    {
      serverOpen: () => this.server !== null,
      statusHooksEnabled: () => this.statusHooksEnabled,
      localHooks: this.localHooks,
      cancelPending: (paneKey) => this.clearAssistantMessageRetry(paneKey),
      normalize: (source, body) => this.normalizeLocalHookPayload(source, body),
      apply: (event, onAccepted) => this.applyNormalizedStatus(event, onAccepted)
    }
  )

  private observedLocalHook?: { accepted: boolean; receivedAt?: number }
  protected readonly claudeHelperKills = new ClaudeHelperKillPoller(this.state, {
    current: (paneKey) => {
      const row = this.state.lastStatusByPaneKey.get(paneKey)
      const body = { payload: { transcript_path: row?.providerSession?.transcriptPath } }
      return this.localHooks.accepts('claude', body, paneKey) ? row : undefined
    },
    publish: (event) => this.applyRestatedStatus(event),
    listening: () =>
      this.server?.listening === true && this.statusHooksEnabled && this.ownerStateInitialized
  })

  protected applyObservedLocalHook(
    incoming: IncomingAgentHookEvent,
    onAccepted?: () => void,
    receivedAt?: number
  ): EnrichedAgentHookEventPayload | undefined {
    const previous = this.observedLocalHook
    const context = { accepted: false, receivedAt }
    const isLocalClaude = incoming.payload.agentType === 'claude' && incoming.connectionId === null
    this.observedLocalHook = isLocalClaude ? context : undefined
    const accept = () => (onAccepted?.(), (context.accepted = true))
    try {
      return this.applyNormalizedStatus(incoming, accept, 'hook', receivedAt)
    } finally {
      this.observedLocalHook = previous
    }
  }

  protected override commitStatusRowMutation(
    before: EnrichedAgentHookEventPayload | null | undefined,
    after: EnrichedAgentHookEventPayload | null | undefined,
    emit = true
  ): boolean {
    const hook = this.observedLocalHook
    // Held/restated rows retain their stamp; only a newly admitted typed hook owns observation.
    if (hook?.accepted) {
      hook.accepted = false
      if (after?.observation?.origin === 'hook' && after.observation !== before?.observation) {
        this.claudeHelperKills.schedule(after, hook.receivedAt)
      }
    }
    return super.commitStatusRowMutation(before, after, emit)
  }

  protected activateClaudeHelperObservations(): void {
    this.claudeHelperKills.activate()
  }

  protected clearAllTranscriptPolls(): void {
    this.transcriptPolls.clearAll()
    this.claudeHelperKills.clearAll()
    this.interrupts.clearClaudeEvidence()
  }

  /** Whatever cancels a pending reply retry also ends the pane's pending reads. */
  protected clearAssistantMessageRetry(paneKey: string): void {
    this.assistantMessageRetries.clear(paneKey)
    this.stopReplyReads.end(paneKey)
  }

  /** Server stop or status hooks off: every pending reply retry and read ends. */
  protected clearAllAssistantMessageRetries(): void {
    this.assistantMessageRetries.clearAll()
    this.stopReplyReads.endAll()
  }

  protected clearTranscriptPoll(paneKey: string): void {
    this.transcriptPolls.clear(paneKey)
    this.claudeHelperKills.clear(paneKey)
    this.interrupts.cancelClaudeDismissal(paneKey)
  }

  protected replaceTranscriptPollRow(
    previous: EnrichedAgentHookEventPayload,
    next: EnrichedAgentHookEventPayload
  ): void {
    this.transcriptPolls.replaceRow(previous, next)
  }

  /** Applies a live hook, then reads the reply text it did not carry and a Droid Stop's verdict. */
  protected applyLocalHookAndReply(
    source: AgentHookSource,
    body: unknown,
    event: IncomingAgentHookEvent,
    normalized: NormalizedLocalHook
  ): EnrichedAgentHookEventPayload | undefined {
    const rowBefore = this.state.lastStatusByPaneKey.get(event.paneKey)
    const enriched = this.applyObservedLocalHook(event, normalized.onAccepted)
    if (!enriched) {
      return undefined
    }
    // A refused hook must not retry onto, or end the read of, the row it lost to.
    if (enriched !== rowBefore) {
      firstHookHeardObserver.onHook?.(enriched.payload.agentType, 'local', enriched.paneKey)
      if (!normalized.stopTranscriptPath) {
        this.assistantMessageRetries.schedule(source, body, enriched)
      }
    }
    this.stopReplyReads.follow(source, body, rowBefore, enriched, normalized)
    return enriched
  }

  /** Spool replay applies with its recorded receipt, then follows up on a Stop's reply the same way. */
  protected applyReplayAndReply(
    source: AgentHookSource,
    body: unknown,
    event: AgentHookEventPayload,
    normalized: NormalizedLocalHook,
    receivedAt: number
  ): EnrichedAgentHookEventPayload | undefined {
    const rowBefore = this.state.lastStatusByPaneKey.get(event.paneKey)
    const replay = stampReplayedHookTimestamp(event, receivedAt, rowBefore)
    const enriched = this.applyObservedLocalHook(replay, normalized.onAccepted, receivedAt)
    if (enriched) {
      this.stopReplyReads.follow(source, body, rowBefore, enriched, normalized)
    }
    return enriched
  }
}
