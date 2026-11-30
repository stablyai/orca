import { AgentHookStartup } from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { clearAllListenerCaches } from '../../../shared/agent-hook-listener/listener-state'
import { pluginHookWanted } from '../../plugins/hooks/plugin-hook-dispatch'
import { trackEmptyPaneKeyHook } from './server-transport-rules'
import { AgentHookServerClaudeStatusLineModel } from './server-claude-statusline-model'
import { AgentHookTransportController } from './server-transport-controller'
import type { HookServerStartOptions } from './server-types'

export abstract class AgentHookServerLifecycle extends AgentHookServerClaudeStatusLineModel {
  private readonly startup = new AgentHookStartup()
  private readonly transport = new AgentHookTransportController()

  start(options?: HookServerStartOptions): Promise<void> {
    return this.startup.start((isCurrent) => this.startListener(options, isCurrent))
  }

  protected override hasActiveTransport(): boolean {
    return this.transport.hasActiveTransport()
  }

  protected override isTransportListening(): boolean {
    return this.transport.isListening()
  }

  protected override onStatusHooksConfigChanged(): void {
    this.syncIngestHostConfig()
  }

  syncPluginToolDecisionInterest(): void {
    this.syncIngestHostConfig()
  }

  private currentIngestHostConfig() {
    return {
      statusHooksEnabled: this.statusHooksEnabled,
      statusHookGeneration: this.statusHookGeneration,
      pluginPreToolUseDecisionWanted: pluginHookWanted('agent.tool.before')
    }
  }

  private syncIngestHostConfig(): void {
    this.transport.updateConfig(this.currentIngestHostConfig())
  }

  private async receiveClaudeAgentViewReply(body: unknown): Promise<Record<string, unknown>> {
    const { durable, observed, ...reply } = this.claudeAgentViews.receive(body, {
      sameMachine: this.claudeViewMayGoQuiet(body)
    })
    // Acknowledged only once saved, so a quit before the save cannot strand an idle Claude.
    const saved = (durable || observed) && (await this.claudeAgentViews.saved())
    return saved ? { ...reply, durable, observed } : reply
  }

  private createSharedTransportBridge() {
    return {
      initializeStatusHookOwner: () => this.initializeStatusHookOwner(),
      onStartupPromptClaim: (body: unknown) => this.onStartupPromptClaim?.(body),
      receiveClaudeAgentView: (body: unknown) => this.receiveClaudeAgentViewReply(body),
      onClaudeStatusLine: (event: Parameters<NonNullable<typeof this.onClaudeStatusLine>>[0]) =>
        this.onClaudeStatusLine?.(event),
      applyClaudeStatusLineModel: (
        report: Parameters<AgentHookServerClaudeStatusLineModel['applyClaudeStatusLineModel']>[0]
      ) => this.applyClaudeStatusLineModel(report),
      recordTransportInterference: (
        source: Parameters<typeof this.transportInterference.record>[0]['source'],
        error: Parameters<typeof this.transportInterference.record>[0]['error']
      ) => this.transportInterference.record({ source, error }),
      trackEmptyPaneKey: (body: unknown) =>
        trackEmptyPaneKeyHook(body, this.attributionDiagnostics),
      normalizePaneKeyAlias: (body: unknown) => this.normalizeHookBodyPaneKeyAlias(body),
      ingestTmuxHook: (
        source: Parameters<AgentHookServerLifecycle['ingestTmuxHook']>[0],
        body: unknown
      ) => this.ingestTmuxHook(source, body),
      checkHookOwner: (
        source: Parameters<AgentHookServerLifecycle['checkHookOwner']>[0],
        body: unknown
      ) => this.checkHookOwner(source, body),
      prefetchCodexRollout: (body: unknown) =>
        this.codexRolloutPrefetcher.prefetch(this.state, body),
      ingestLocalHook: (
        source: Parameters<AgentHookServerLifecycle['ingestLocalHook']>[0],
        body: unknown
      ) => this.ingestLocalHook(source, body)
    }
  }

  private async startListener(
    options: HookServerStartOptions | undefined,
    isCurrent: () => boolean
  ): Promise<void> {
    if (this.hasActiveTransport()) {
      if (options?.statusHooksEnabled !== undefined) {
        this.setStatusHooksEnabled(options.statusHooksEnabled)
      }
      return
    }
    this.statusHooksEnabled = options?.statusHooksEnabled !== false
    if (options?.env) {
      this.env = options.env
    }
    if (options?.userDataPath) {
      // Namespace dev endpoints per instance; packaged endpoints stay stable for PTY reconnect.
      this.configureEndpointPaths(options.userDataPath, options.endpointNamespace)
    }
    this.token = randomUUID()
    this.endpointFileWritten = false
    this.closeStatusSnapshotWriter()
    if (this.statusHooksEnabled) {
      await this.initializeStatusHookOwner()
    }
    if (!isCurrent()) {
      return
    }
    if (this.endpointDir) {
      void this.restoreClaudeAgentViews(join(this.endpointDir, 'claude-agent-views.json'))
    }
    try {
      await this.transport.start({
        isCurrent,
        getIdentity: () => ({ token: this.token, env: this.env }),
        getCurrentConfig: () => this.currentIngestHostConfig(),
        createInProcessBridge: () => ({
          ...this.createSharedTransportBridge(),
          getToken: () => this.token,
          getStatusHookGeneration: () => this.statusHookGeneration,
          isStatusCurrent: (generation) =>
            this.statusHooksEnabled && this.statusHookGeneration === generation,
          respondToHook: (req, res, source, body, accepted) =>
            this.respondToHook(req, res, source, body, accepted)
        }),
        createHostedBridge: () => ({
          ...this.createSharedTransportBridge(),
          isCurrent,
          isStatusCurrent: (generation) =>
            isCurrent() && this.statusHooksEnabled && this.statusHookGeneration === generation,
          isOwnerStateInitialized: () => this.ownerStateInitialized,
          hasTmuxHookCandidate: (source, body) =>
            (source === 'opencode' || source === 'opencode2') &&
            typeof body === 'object' &&
            body !== null &&
            'tmux' in body,
          observeClaudePermission: (event) => this.claudePermissionHooks.observe(event),
          holdHostedClaudePermission: (decisionHeader, event, writeReply, registerCancel) =>
            this.claudePermissionHooks.holdHosted(decisionHeader, event, writeReply, registerCancel)
        }),
        onInitialReady: (boundPort) => {
          this.port = boundPort
          this.activateClaudeHelperObservations()
          this.maybeWriteEndpointFile()
          this.scheduleReplayTranscriptPolls()
        },
        onPortChanged: (boundPort) => {
          this.port = boundPort
          this.maybeWriteEndpointFile()
        }
      })
    } catch (error) {
      this.rollbackTransportStart()
      throw error
    }
    if (isCurrent() && this.statusHooksEnabled) {
      this.startOpenCodeBinderLoop()
    }
  }

  private rollbackTransportStart(): void {
    this.replayTranscriptPolls.clear()
    this.transport.stop()
    this.server = null
    this.port = 0
    this.token = ''
    this.endpointFileWritten = false
  }

  /** Quit retains status until chat teardown reads resumable child and background work. */
  stop(options?: { keepStatus?: boolean }): void {
    this.startup.stop()
    this.claudeAgentViews.close()
    this.claudePermissionHooks.drain()
    // Terminal status may still have a pending write while hook ingress is disabled.
    if (this.statusHooksEnabled || this.statusPersistTimer) {
      this.flushStatusPersistSync()
    }
    this.stopOpenCodeBinderLoop()
    this.stopTmuxStatus()
    this.rollbackTransportStart()
    this.env = 'production'
    this.onAgentStatus = null
    this.onClaudeStatusLine = null
    this.clearStartupPromptClaims?.()
    this.clearStartupPromptClaims = null
    this.onStartupPromptClaim = null
    this.onPaneStatusCleared = null
    this.onTransportInterference = null
    this.transportInterference.reset()
    this.clearAllAssistantMessageRetries()
    this.hookSilenceRechecks.clear()
    this.clearModelWaits()
    this.programStatusFacetRepublishes.clear()
    this.clearAllTranscriptPolls()
    this.claudeOwedNotificationExpiry.clearAll()
    this.endpointDir = null
    this.endpointFilePathCache = null
    this.endpointFileWritten = false
    this.setStatusFilePath(null)
    this.closeStatusSnapshotWriter()
    this.agentIdentities.close()
    this.clearRuntimeStatusQueries()
    this.hydratedAuthorityCommitments = Object.freeze([])
    this.hydratedLaunchTokenHashByPaneKey.clear()
    this.persistedAuthorityCommitmentsByPaneKey.clear()
    this.revokedHydratedAuthorityCommitments = new WeakSet()
    this.currentAuthorityObservations.clear()
    this.promptSentDedupeByPaneKey.clear()
    this.closedAgentStatusTabIds.clear()
    this.closedAgentStatusPaneKeys.clear()
    this.restartedStatusLaunchTokenHashByPaneKey.clear()
    this.retiredPaneFencesByKey.clear()
    this.connectionTimestampWatermarkById.clear()
    this.evidenceObservedAtByPaneKey.clear()
    this.programStatusFacets.clear()
    this.activeHookTurnCompletedAtByPaneKey.clear()
    this.legacyPaneKeyAliases.clear()
    this.paneKeyAliasPersistenceListener = null
    this.ownerStateInitialized = false
    // Leave the endpoint: stale files fail open, and unlinking can race another Orca instance.
    this.providerRowsByTab = null
    clearAllListenerCaches(this.state)
    if (!options?.keepStatus) {
      this.resetCanonicalStatus()
      this.notifyStatusChangeListeners()
    }
    this.paneStatusClearListeners.clear()
    this.statusDropListeners.clear()
    this.statusChangeListeners.clear()
    this.statusFreshnessListeners.clear()
    this.providerSessionChangeListeners.clear()
    this.enrichedStatusListeners.clear()
    this.statusRowMutationListeners.clear()
  }
}
