import {
  AgentHookStartup,
  listenForAgentHooks
} from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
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
import { readRequestBody } from '../../../shared/agent-hook-listener/request-body'
import { hookPathname, resolveHookSource } from '../../../shared/agent-hook-listener/source-routing'
import { HOOK_REQUEST_SLOWLORIS_MS } from '../../../shared/agent-hook-listener/listener-limits'
import { isMatchingAgentHookToken } from '../../../shared/agent-hook-listener/transport/agent-hook-token-check'
import { isHookRequestTruncatedError } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { clearAllListenerCaches } from '../../../shared/agent-hook-listener/listener-state'
import { trackEmptyPaneKeyHook } from './server-transport-rules'
import { AgentHookServerClaudeStatusLineModel } from './server-claude-statusline-model'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '../../../shared/agent-launch/startup/opencode-startup-prompt'
import { CLAUDE_AGENT_VIEW_PATH } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'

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
      this.hookPaneAgent = options?.hookPaneAgent ?? this.hookPaneAgent
      if (options?.statusHooksEnabled !== undefined) {
        this.setStatusHooksEnabled(options.statusHooksEnabled, options.allowLocalHook)
      }
      return
    }
    this.hookPaneAgent = options?.hookPaneAgent
    this.allowLocalHook = options?.allowLocalHook
    this.statusHooksEnabled = options?.statusHooksEnabled !== false

    this.env = options?.env || this.env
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
    const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (req.method !== 'POST') {
        res.writeHead(404).end()
        return
      }
      if (!isMatchingAgentHookToken(req.headers['x-orca-agent-hook-token'], this.token)) {
        res.writeHead(403).end()
        return
      }
      // A refused request makes retained plugins retry a disabled event after re-enable.
      const disabledHookStatus = this.allowLocalHook ? 204 : 404
      const statusHookGeneration = this.statusHookGeneration
      const isStatusCurrent = () =>
        isCurrent() && this.statusHooksEnabled && this.statusHookGeneration === statusHookGeneration
      // Track our slowloris timeout so it cannot count as external transport interference.
      let destroyedBySlowlorisCap = false
      req.setTimeout(HOOK_REQUEST_SLOWLORIS_MS, () => {
        destroyedBySlowlorisCap = true
        req.destroy()
      })
      const pathname = hookPathname(req.url)
      if (!this.statusHooksEnabled && pathname !== OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
        req.resume()
        res.writeHead(disabledHookStatus).end()
        return
      }
      try {
        const body = await readRequestBody(req)
        if (!isCurrent()) {
          res.writeHead(204).end()
          return
        }
        if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
          res.writeHead(200, { 'content-type': 'application/json' })
          const claim = this.onStartupPromptClaim?.(body)
          res.end(
            JSON.stringify({
              allowed: claim === true,
              ...(claim === 'pending' ? { pending: true } : {})
            })
          )
          return
        }
        if (!isStatusCurrent()) {
          res.writeHead(disabledHookStatus).end()
          return
        }
        if (pathname === CLAUDE_AGENT_VIEW_PATH && this.acceptsClaudeRoute(body)) {
          const { durable, observed, ...reply } = this.claudeAgentViews.receive(body, {
            sameMachine: this.claudeViewMayGoQuiet(body)
          })
          // Acknowledged only once saved, so a quit before the save cannot strand an idle Claude;
          // without the flag the mod registers again and keeps checking in.
          const saved = (durable || observed) && (await this.claudeAgentViews.saved())
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify(saved ? { ...reply, durable, observed } : reply))
          return
        }
        await this.initializeStatusHookOwner()
        if (!isStatusCurrent()) {
          res.writeHead(disabledHookStatus).end()
          return
        }
        if (pathname === CLAUDE_STATUSLINE_PATHNAME) {
          const form = this.acceptsClaudeRoute(body) ? readClaudeStatusLineForm(body) : null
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
          res.writeHead(204).end()
          return
        }
        const source = resolveHookSource(pathname)
        if (!source) {
          res.writeHead(404).end()
          return
        }
        const hookBody = readWindowsHookAgentProcess(
          mergeAgentHookRequestHeaders(body, req.headers)
        )
        trackEmptyPaneKeyHook(hookBody, this.attributionDiagnostics)
        const aliasedBody = this.normalizeHookBodyPaneKeyAlias(hookBody)
        if (await this.ingestTmuxHook(source, aliasedBody)) {
          res.writeHead(204).end()
          return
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
            res.writeHead(204).end()
            return
          }
          toolCallOwner = prefetch
            ? prefetch.run(() => this.ingestLocalHook(source, aliasedBody))
            : this.ingestLocalHook(source, aliasedBody)
        } finally {
          prefetch?.release()
        }
        await this.respondToHook(req, res, source, aliasedBody, toolCallOwner)
      } catch (error) {
        if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
          if (isHookRequestTruncatedError(error) && !destroyedBySlowlorisCap) {
            res.writeHead(503)
            res.end()
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end('{"allowed":false}')
          return
        }
        // Authenticated body truncation can interrupt all hook status; record it despite fail-open handling (#11217).
        if (isHookRequestTruncatedError(error) && !destroyedBySlowlorisCap) {
          this.transportInterference.record({ source: resolveHookSource(pathname) ?? null, error })
        }
        // Malformed hooks must not block the agent.
        res.writeHead(204).end()
      }
    }
    // Held, there is no server object yet, and the owner was loaded without draining the offline hook spool.
    const openIngress = async (): Promise<void> => {
      await (options?.holdIngress && this.statusHooksEnabled && this.initializeStatusHookOwner())
      if (!isCurrent()) {
        return
      }
      // Node ignores handler promises; handleRequest catches request errors internally.
      const server = (this.server = createServer((req, res) => void handleRequest(req, res)))
      try {
        await listenForAgentHooks(
          server,
          0,
          isCurrent,
          () => {
            const address = server.address()
            if (address && typeof address === 'object') {
              this.port = address.port
            }
            this.activateClaudeHelperObservations()
            this.maybeWriteEndpointFile()
            this.scheduleReplayTranscriptPolls()
          },
          (error) => console.error('[agent-hooks] server error', error)
        )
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
  stop(options?: { keepStatus?: boolean }): void {
    this.startup.stop()
    this.stopStatusHookLifecycle()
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
    this.dshChildLivenessExpiry.clearAll()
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
