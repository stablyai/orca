import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { HookRequestTruncatedError } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { withPrefetchedRolloutReads } from '../../../shared/agent-hook-listener/providers/codex/codex-rollout-prefetch-scope'
import { trackEmptyPaneKeyHook } from './server-transport-rules'
import { AgentHookServerClaudeStatusLineModel } from './server-claude-statusline-model'
import type { NormalizedLocalHook } from './server-types'
import {
  AGENT_TOOL_DECISION_HEADER,
  answerAgentToolPluginHooks
} from '../tool-events/agent-tool-plugin-hooks'
import { pluginHookWanted } from '../../plugins/hooks/plugin-hook-dispatch'
import {
  AgentHookIngestHostClient,
  getAgentHookIngestHostSpawner
} from '../ingest-host/agent-hook-ingest-host-client'
import type { IngestHostBatchEvent } from '../ingest-host/agent-hook-ingest-protocol'
import { dispatchHostedRpcRequest, HostedRpcAbortRegistry } from './server-hosted-rpc'

const INGEST_HOST_CRASH_LIMIT = 3
const INGEST_HOST_CRASH_WINDOW_MS = 5 * 60_000
const INGEST_HOST_RESTART_BACKOFF_MS = [250, 1_000, 3_000] as const

export abstract class AgentHookServerHostedIngest extends AgentHookServerClaudeStatusLineModel {
  private ingestHost: AgentHookIngestHostClient | null = null
  private ingestHostRestartTimer: ReturnType<typeof setTimeout> | null = null
  private ingestHostCrashTimestamps: number[] = []
  private readonly hostedRpcAborts = new HostedRpcAbortRegistry()
  private hostedIngestChain: Promise<void> = Promise.resolve()

  protected abstract startInProcessHttpServer(
    isCurrent: () => boolean,
    preferredPort: number,
    initialStartup: boolean
  ): Promise<void>

  /** Pushes live `agent.tool.before` plugin interest to the ingest utility host. */
  syncPluginToolHookInterest(): void {
    this.ingestHost?.sendConfig({
      pluginWantsPreToolDecision: pluginHookWanted('agent.tool.before')
    })
  }

  protected override syncIngestHostStatusHooksEnabled(enabled: boolean): void {
    this.ingestHost?.sendConfig({ statusHooksEnabled: enabled })
  }

  protected async tryStartIngestHost(isCurrent: () => boolean): Promise<number | null> {
    if (!getAgentHookIngestHostSpawner()) {
      return null
    }
    const client = new AgentHookIngestHostClient()
    const port = await client.start(
      {
        token: this.token,
        statusHooksEnabled: this.statusHooksEnabled,
        pluginWantsPreToolDecision: pluginHookWanted('agent.tool.before')
      },
      {
        onBatch: (events) => {
          if (!isCurrent() || this.ingestHost !== client) {
            return
          }
          this.enqueueHostedWork(() => this.processHostedBatch(events, isCurrent))
        },
        onRpcRequest: (request) => {
          if (!isCurrent() || this.ingestHost !== client) {
            return
          }
          const statusHookGeneration = this.statusHookGeneration
          dispatchHostedRpcRequest(
            {
              client,
              isCurrentHost: () => this.ingestHost === client,
              isStatusCurrent: () =>
                isCurrent() &&
                this.statusHooksEnabled &&
                this.statusHookGeneration === statusHookGeneration,
              onStartupPromptClaim: this.onStartupPromptClaim,
              claudeAgentViews: this.claudeAgentViews,
              claudeViewMayGoQuiet: (body) => this.claudeViewMayGoQuiet(body),
              claudePermissionHooks: this.claudePermissionHooks,
              ensureOwnerInitialized: () =>
                this.ownerStateInitialized ? Promise.resolve() : this.initializeStatusHookOwner(),
              ingestHookBody: (source, hookBody, isStatusCurrent) =>
                this.ingestNormalizedLocalHookBody(source, hookBody, isStatusCurrent),
              enqueueHookWork: (work) => this.enqueueHostedWork(work),
              aborts: this.hostedRpcAborts
            },
            request
          )
        },
        onRpcAborted: (id) => this.hostedRpcAborts.fire(id),
        onHostLost: (reason) => {
          if (this.ingestHost === client) {
            this.handleIngestHostLost(isCurrent, reason)
          }
        }
      }
    )
    if (port === null || !isCurrent()) {
      client.stop()
      return null
    }
    this.ingestHost = client
    this.ingestHostActive = true
    this.ingestHostListening = true
    return port
  }

  protected stopIngestHostTransport(): void {
    this.clearIngestHostRestartTimer()
    this.ingestHostCrashTimestamps = []
    this.hostedRpcAborts.abortAll()
    this.ingestHost?.stop()
    this.ingestHost = null
    this.ingestHostActive = false
    this.ingestHostListening = false
  }

  protected async ingestNormalizedLocalHookBody(
    source: AgentHookSource,
    hookBody: unknown,
    isStatusCurrent: () => boolean
  ): Promise<{ aliasedBody: unknown; toolCallOwner: NormalizedLocalHook['event'] }> {
    trackEmptyPaneKeyHook(hookBody, this.attributionDiagnostics)
    const aliasedBody = this.normalizeHookBodyPaneKeyAlias(hookBody)
    if (await this.ingestTmuxHook(source, aliasedBody)) {
      return { aliasedBody, toolCallOwner: null }
    }
    await this.checkHookOwner(source, aliasedBody)
    // Why: rollout reads stay off the main thread; a slow open on Windows froze the window (#43539).
    const prefetch =
      source === 'codex'
        ? await this.codexRolloutPrefetcher.prefetch(this.state, aliasedBody)
        : undefined
    let toolCallOwner: NormalizedLocalHook['event'] = null
    try {
      if (!isStatusCurrent()) {
        return { aliasedBody, toolCallOwner: null }
      }
      toolCallOwner = withPrefetchedRolloutReads(prefetch?.reads, () =>
        this.ingestLocalHook(source, aliasedBody)
      )
    } finally {
      prefetch?.release()
    }
    return { aliasedBody, toolCallOwner }
  }

  private enqueueHostedWork(work: () => Promise<void>): void {
    this.hostedIngestChain = this.hostedIngestChain.then(work).catch((error: unknown) => {
      console.error('[agent-hooks] hosted ingest processing failed', error)
    })
  }

  private handleIngestHostLost(isCurrent: () => boolean, reason: string): void {
    const previousPort = this.port
    this.ingestHost = null
    this.ingestHostActive = false
    this.ingestHostListening = false
    this.hostedRpcAborts.abortAll()
    if (!isCurrent()) {
      return
    }
    console.warn(`[agent-hooks] ingest host lost (${reason}); activating in-process fallback`)
    void this.activateInProcessFallbackAndScheduleRestart(isCurrent, previousPort)
  }

  private async activateInProcessFallbackAndScheduleRestart(
    isCurrent: () => boolean,
    previousPort: number
  ): Promise<void> {
    if (!this.server && isCurrent()) {
      try {
        await this.startInProcessHttpServer(isCurrent, previousPort, false)
      } catch {
        if (!isCurrent()) {
          return
        }
        try {
          await this.startInProcessHttpServer(isCurrent, 0, false)
        } catch (error) {
          console.error('[agent-hooks] in-process fallback bind failed', error)
        }
      }
    }
    if (!isCurrent()) {
      return
    }
    const now = Date.now()
    this.ingestHostCrashTimestamps = this.ingestHostCrashTimestamps.filter(
      (timestamp) => now - timestamp <= INGEST_HOST_CRASH_WINDOW_MS
    )
    this.ingestHostCrashTimestamps.push(now)
    if (this.ingestHostCrashTimestamps.length > INGEST_HOST_CRASH_LIMIT) {
      console.warn(
        `[agent-hooks] ingest host crashed ${this.ingestHostCrashTimestamps.length} times in 5 minutes; staying on in-process listener`
      )
      return
    }
    const backoffIndex = Math.min(
      this.ingestHostCrashTimestamps.length - 1,
      INGEST_HOST_RESTART_BACKOFF_MS.length - 1
    )
    const delayMs = INGEST_HOST_RESTART_BACKOFF_MS[backoffIndex]!
    this.clearIngestHostRestartTimer()
    this.ingestHostRestartTimer = setTimeout(() => {
      this.ingestHostRestartTimer = null
      if (isCurrent()) {
        void this.restartIngestHostFromFallback(isCurrent)
      }
    }, delayMs)
    this.ingestHostRestartTimer.unref?.()
  }

  private async restartIngestHostFromFallback(isCurrent: () => boolean): Promise<void> {
    const port = await this.tryStartIngestHost(isCurrent)
    if (port === null || !isCurrent()) {
      return
    }
    this.port = port
    this.maybeWriteEndpointFile()
    // Drain any in-flight gap requests on the fallback listener while new hooks go to the host.
    const fallbackServer = this.server
    this.server = null
    fallbackServer?.close()
  }

  private async processHostedBatch(
    events: IngestHostBatchEvent[],
    isCurrent: () => boolean
  ): Promise<void> {
    for (const event of events) {
      if (!isCurrent()) {
        return
      }
      if (event.kind === 'transport-interference') {
        this.transportInterference.record({
          source: event.source,
          error: new HookRequestTruncatedError(event.bytesRead, event.contentLength)
        })
        continue
      }
      if (!this.statusHooksEnabled) {
        continue
      }
      if (event.kind === 'claude-statusline') {
        if (event.rateLimits) {
          this.onClaudeStatusLine?.(event.rateLimits)
        }
        if (event.modelReport) {
          this.applyClaudeStatusLineModel(event.modelReport)
        }
        continue
      }
      await this.ingestHostedHookEvent(event.source, event.body, event.decisionHeader, isCurrent)
    }
  }

  private async ingestHostedHookEvent(
    source: AgentHookSource,
    hookBody: unknown,
    decisionHeader: string | undefined,
    isCurrent: () => boolean
  ): Promise<void> {
    const statusHookGeneration = this.statusHookGeneration
    const isStatusCurrent = (): boolean =>
      isCurrent() && this.statusHooksEnabled && this.statusHookGeneration === statusHookGeneration
    if (!this.ownerStateInitialized) {
      await this.initializeStatusHookOwner()
    }
    if (!isStatusCurrent()) {
      return
    }
    const { aliasedBody, toolCallOwner } = await this.ingestNormalizedLocalHookBody(
      source,
      hookBody,
      isStatusCurrent
    )
    if (!toolCallOwner) {
      return
    }
    if (source === 'claude') {
      this.claudePermissionHooks.observe(toolCallOwner)
    }
    if (pluginHookWanted('agent.tool.before') || pluginHookWanted('agent.tool.after')) {
      const headers = decisionHeader ? { [AGENT_TOOL_DECISION_HEADER]: decisionHeader } : {}
      void answerAgentToolPluginHooks(source, aliasedBody, headers, toolCallOwner).catch(
        () => undefined
      )
    }
  }

  private clearIngestHostRestartTimer(): void {
    if (this.ingestHostRestartTimer !== null) {
      clearTimeout(this.ingestHostRestartTimer)
      this.ingestHostRestartTimer = null
    }
  }
}
