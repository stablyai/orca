import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { listenForAgentHooks } from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import {
  CLAUDE_STATUSLINE_PATHNAME,
  readClaudeStatusLineForm,
  readClaudeStatusLineRateLimits,
  type ClaudeStatusLineRateLimits
} from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import {
  readClaudeStatusLineModel,
  type ClaudeStatusLineModel
} from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'
import { mergeAgentHookRequestHeaders } from '../../../shared/agent-hook-listener/hook-envelope'
import { readRequestBody } from '../../../shared/agent-hook-listener/request-body'
import { resolveHookSource } from '../../../shared/agent-hook-listener/source-routing'
import { HOOK_REQUEST_SLOWLORIS_MS } from '../../../shared/agent-hook-listener/listener-limits'
import {
  isHookRequestTruncatedError,
  type HookRequestTruncatedError
} from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '../../../shared/agent-launch/startup/opencode-startup-prompt'
import { CLAUDE_AGENT_VIEW_PATH } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import {
  withPrefetchedRolloutReads,
  type PrefetchedRolloutReads
} from '../../../shared/agent-hook-listener/providers/codex/codex-rollout-prefetch-scope'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { NormalizedLocalHook } from './server-types'

export type InProcessHttpBridge = {
  getToken(): string
  getStatusHookGeneration(): number
  isStatusCurrent(generation: number): boolean
  initializeStatusHookOwner(): Promise<void>
  onStartupPromptClaim(body: unknown): boolean | 'pending' | undefined
  receiveClaudeAgentView(body: unknown): Promise<Record<string, unknown>>
  onClaudeStatusLine(event: ClaudeStatusLineRateLimits): void
  applyClaudeStatusLineModel(report: ClaudeStatusLineModel): void
  recordTransportInterference(
    source: AgentHookSource | null,
    error: HookRequestTruncatedError
  ): void
  trackEmptyPaneKey(body: unknown): void
  normalizePaneKeyAlias(body: unknown): unknown
  ingestTmuxHook(source: AgentHookSource, body: unknown): Promise<boolean>
  checkHookOwner(source: AgentHookSource, body: unknown): Promise<unknown> | undefined
  prefetchCodexRollout(body: unknown): Promise<
    | {
        reads: PrefetchedRolloutReads
        release: () => void
      }
    | undefined
  >
  ingestLocalHook(source: AgentHookSource, body: unknown): NormalizedLocalHook['event']
  respondToHook(
    req: IncomingMessage,
    res: ServerResponse,
    source: AgentHookSource,
    body: unknown,
    accepted: NormalizedLocalHook['event']
  ): Promise<void>
}

export async function startInProcessAgentHookHttpServer(
  bridge: InProcessHttpBridge,
  isCurrent: () => boolean,
  onListening: (port: number) => void
): Promise<Server> {
  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'POST') {
      res.writeHead(404)
      res.end()
      return
    }
    if (req.headers['x-orca-agent-hook-token'] !== bridge.getToken()) {
      res.writeHead(403)
      res.end()
      return
    }
    const statusHookGeneration = bridge.getStatusHookGeneration()
    const isStatusCurrent = () => isCurrent() && bridge.isStatusCurrent(statusHookGeneration)
    let destroyedBySlowlorisCap = false
    req.setTimeout(HOOK_REQUEST_SLOWLORIS_MS, () => {
      destroyedBySlowlorisCap = true
      req.destroy()
    })
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    try {
      const body = await readRequestBody(req)
      if (!isCurrent()) {
        res.writeHead(204)
        res.end()
        return
      }
      if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
        res.writeHead(200, { 'content-type': 'application/json' })
        const claim = bridge.onStartupPromptClaim(body)
        res.end(
          JSON.stringify({
            allowed: claim === true,
            ...(claim === 'pending' ? { pending: true } : {})
          })
        )
        return
      }
      if (!isStatusCurrent()) {
        res.writeHead(404)
        res.end()
        return
      }
      if (pathname === CLAUDE_AGENT_VIEW_PATH) {
        const reply = await bridge.receiveClaudeAgentView(body)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(reply))
        return
      }
      await bridge.initializeStatusHookOwner()
      if (!isStatusCurrent()) {
        res.writeHead(404)
        res.end()
        return
      }
      if (pathname === CLAUDE_STATUSLINE_PATHNAME) {
        const form = readClaudeStatusLineForm(body)
        if (form) {
          const statusLineEvent = readClaudeStatusLineRateLimits(form)
          if (statusLineEvent) {
            bridge.onClaudeStatusLine(statusLineEvent)
          }
          const modelReport = readClaudeStatusLineModel(form)
          if (modelReport) {
            bridge.applyClaudeStatusLineModel(modelReport)
          }
        }
        res.writeHead(204)
        res.end()
        return
      }
      const source = resolveHookSource(pathname)
      if (!source) {
        res.writeHead(404)
        res.end()
        return
      }
      const hookBody = mergeAgentHookRequestHeaders(body, req.headers)
      bridge.trackEmptyPaneKey(hookBody)
      const aliasedBody = bridge.normalizePaneKeyAlias(hookBody)
      if (await bridge.ingestTmuxHook(source, aliasedBody)) {
        res.writeHead(204)
        res.end()
        return
      }
      await bridge.checkHookOwner(source, aliasedBody)
      const prefetch =
        source === 'codex' ? await bridge.prefetchCodexRollout(aliasedBody) : undefined
      let toolCallOwner: NormalizedLocalHook['event'] = null
      try {
        if (!isStatusCurrent()) {
          res.writeHead(204)
          res.end()
          return
        }
        toolCallOwner = withPrefetchedRolloutReads(prefetch?.reads, () =>
          bridge.ingestLocalHook(source, aliasedBody)
        )
      } finally {
        prefetch?.release()
      }
      await bridge.respondToHook(req, res, source, aliasedBody, toolCallOwner)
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
      if (isHookRequestTruncatedError(error) && !destroyedBySlowlorisCap) {
        bridge.recordTransportInterference(resolveHookSource(pathname) ?? null, error)
      }
      res.writeHead(204)
      res.end()
    }
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res)
  })
  await listenForAgentHooks(
    server,
    0,
    isCurrent,
    () => {
      const address = server.address()
      const boundPort = address && typeof address === 'object' ? address.port : 0
      onListening(boundPort)
    },
    (error) => console.error('[agent-hooks] server error', error)
  )
  return server
}
