import {
  AgentHookStartup,
  listenForAgentHooks
} from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import {
  CLAUDE_STATUSLINE_PATHNAME,
  readClaudeStatusLineForm,
  readClaudeStatusLineRateLimits
} from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { readClaudeStatusLineModel } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'
import { mergeAgentHookRequestHeaders } from '../../../shared/agent-hook-listener/hook-envelope'
import { readWindowsHookAgentProcess } from './windows-hook-agent-process'
import { resolveHookSource } from '../../../shared/agent-hook-listener/source-routing'
import { clearAllListenerCaches } from '../../../shared/agent-hook-listener/listener-state'
import { trackEmptyPaneKeyHook } from './server-transport-rules'
import { AgentHookServerClaudeStatusLineModel } from './server-claude-statusline-model'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '../../../shared/agent-launch/startup/opencode-startup-prompt'
import { CLAUDE_AGENT_VIEW_PATH } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'

import {
  createHookHttpServer,
  type HookHttpHandler,
  type HookHttpRequestHandler
} from '../ingress/hook-http-request'
import { startHostedHookIngress } from '../ingress/hosted-hook-ingress'

import type { HookServerStartOptions, NormalizedLocalHook } from './server-types'

export abstract class AgentHookServerLifecycle extends AgentHookServerClaudeStatusLineModel {
  private readonly startup = new AgentHookStartup()

  start(options?: HookServerStartOptions): Promise<void> {
    return this.startup.start((isCurrent) => this.startListener(options, isCurrent))
  }

  private async startListener(
    options: HookServerStartOptions | undefined,
    isCurrent: () => boolean
  ): Promise<void> {
    if (this.server) {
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
    this.heldIngress = options?.holdIngress ? () => openIngress() : null
    if (this.statusHooksEnabled) {
      await this.initializeStatusHookOwner()
    }
    if (!isCurrent()) {
      return
    }
    if (this.endpointDir) {
      void this.restoreClaudeAgentViews(join(this.endpointDir, 'claude-agent-views.json'))
    }
    const handleRequest: HookHttpRequestHandler = async (
      { pathname, headers, body, statusGeneration },
      response
    ) => {
      try {
        if (!isCurrent()) {
          return await response.end(204)
        }
        if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
          const claim = this.onStartupPromptClaim?.(body)
          return await response.end(
            200,
            JSON.stringify({
              allowed: claim === true,
              ...(claim === 'pending' ? { pending: true } : {})
            })
          )
        }
        const isStatusCurrent = () =>
          isCurrent() && this.statusHooksEnabled && this.statusHookGeneration === statusGeneration
        if (!isStatusCurrent()) {
          return await response.end(404)
        }
        if (pathname === CLAUDE_AGENT_VIEW_PATH) {
          const { durable, observed, ...reply } = this.claudeAgentViews.receive(body, {
            sameMachine: this.claudeViewMayGoQuiet(body)
          })
          // Acknowledged only once saved, so a quit before the save cannot strand an idle Claude;
          // without the flag the mod registers again and keeps checking in.
          const saved = (durable || observed) && (await this.claudeAgentViews.saved())
          return await response.end(
            200,
            JSON.stringify(saved ? { ...reply, durable, observed } : reply)
          )
        }
        await this.initializeStatusHookOwner()
        if (!isStatusCurrent()) {
          return await response.end(404)
        }
        if (pathname === CLAUDE_STATUSLINE_PATHNAME) {
          const form = readClaudeStatusLineForm(body)
          if (form) {
            const statusLineEvent = readClaudeStatusLineRateLimits(form)
            if (statusLineEvent) {
              this.onClaudeStatusLine?.(statusLineEvent)
            }
            const modelReport = readClaudeStatusLineModel(form)
            if (modelReport) {
              this.applyClaudeStatusLineModel(modelReport)
            }
          }
          return await response.end(204)
        }
        const source = resolveHookSource(pathname)
        if (!source) {
          return await response.end(404)
        }
        const hookBody = readWindowsHookAgentProcess(mergeAgentHookRequestHeaders(body, headers))
        trackEmptyPaneKeyHook(hookBody, this.attributionDiagnostics)
        const aliasedBody = this.normalizeHookBodyPaneKeyAlias(hookBody)
        if (await this.ingestTmuxHook(source, aliasedBody)) {
          return await response.end(204)
        }
        await this.checkHookOwner(source, aliasedBody)
        // Why: rollout/transcript reads stay off the main thread; a slow AV open on Windows froze the window (#43539, #55044).
        const prefetch = await this.hookTranscriptPrefetch.prefetchLive(
          this.state,
          source,
          aliasedBody
        )
        let toolCallOwner: NormalizedLocalHook['event'] = null
        try {
          if (!isStatusCurrent()) {
            return await response.end(204)
          }
          toolCallOwner = prefetch
            ? prefetch.run(() => this.ingestLocalHook(source, aliasedBody))
            : this.ingestLocalHook(source, aliasedBody)
        } finally {
          prefetch?.release()
        }
        return await this.respondToHook(response, headers, source, aliasedBody, toolCallOwner)
      } catch {
        if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
          return response.end(200, '{"allowed":false}')
        }
        return response.end(204)
      }
    }
    const onTruncated: HookHttpHandler['onTruncated'] = (source, error, observations) =>
      this.transportInterference.record({ source, error, observations })
    const publish = (port: number): void => {
      if (this.port !== port) {
        this.endpointFileWritten = false
      }
      this.port = port
      this.activateClaudeHelperObservations()
      this.maybeWriteEndpointFile()
      this.scheduleReplayTranscriptPolls()
    }
    const bindLocal = async (port = 0): Promise<void> => {
      if (!isCurrent()) {
        return
      }
      const server = (this.server = createHookHttpServer({
        token: this.token,
        isCurrent,
        statusGeneration: () => this.statusHookGeneration,
        onRequest: handleRequest,
        onTruncated
      }))
      await listenForAgentHooks(server, port, isCurrent, publish, (error) =>
        console.error('[agent-hooks] server error', error)
      )
    }
    const recover = (error: Error): void => {
      console.warn('[agent-hooks] ingress host lost, restoring local listener', error)
      void bindLocal(this.port)
        .catch(() => bindLocal())
        .catch((fallback: unknown) => {
          if (isCurrent()) {
            this.rollbackTransportStart()
            console.error('[agent-hooks] could not restore local listener', fallback)
          }
        })
    }
    const bindHosted = async (): Promise<void> => {
      const hosted = startHostedHookIngress({
        token: this.token,
        generation: this.statusHookGeneration,
        onRequest: handleRequest,
        onTruncated,
        onLost: recover
      })
      if (!hosted) {
        return bindLocal()
      }
      this.server = hosted
      const port = await hosted.port.catch(() => undefined)
      if (port === undefined) {
        return bindLocal()
      }
      if (isCurrent() && hosted.listening) {
        publish(port)
      }
    }
    // Held startup has no listener and never drains the spool before ingress is opened.
    const openIngress = async (): Promise<void> => {
      await (options?.holdIngress && this.statusHooksEnabled && this.initializeStatusHookOwner())
      if (!isCurrent()) {
        return
      }
      try {
        await bindHosted()
      } catch (error) {
        this.rollbackTransportStart()
        throw error
      }
      if (isCurrent() && this.statusHooksEnabled) {
        this.startOpenCodeBinderLoop()
      }
    }
    await (this.heldIngress ? undefined : openIngress())
  }

  /** Opens the listener, endpoint file and replay polls a `holdIngress` start left closed. Only once that `start` has resolved. */
  async openHeldIngress(): Promise<void> {
    const open = this.heldIngress
    this.heldIngress = null
    await open?.()
  }

  private rollbackTransportStart(): void {
    this.heldIngress = null
    this.replayTranscriptPolls.clear()
    this.server?.close()
    this.server = null
    this.port = 0
    this.token = ''
    this.endpointFileWritten = false
  }

  /** Quit retains status until chat teardown reads resumable child and background work. */
  stop(options?: { keepStatus?: boolean }): Promise<void> {
    this.claudeContinuations.requests.clear()
    this.startup.stop()
    this.claudeAgentViews.close()
    this.claudePermissionHooks.drain()
    // Terminal status may still have a pending write while hook ingress is disabled.
    if (this.statusHooksEnabled || this.statusPersistTimer) {
      this.flushStatusPersistSync()
    }
    this.stopOpenCodeBinderLoop()
    this.stopTmuxStatus()
    const ingressClosed = this.server?.whenClosed?.()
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
    return ingressClosed ?? Promise.resolve()
  }
}
