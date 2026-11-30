import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { listenForAgentHooks } from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import { readRequestBody } from '../../../shared/agent-hook-listener/request-body'
import { resolveHookSource } from '../../../shared/agent-hook-listener/source-routing'
import { HOOK_REQUEST_SLOWLORIS_MS } from '../../../shared/agent-hook-listener/listener-limits'
import { isHookRequestTruncatedError } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { CLAUDE_STATUSLINE_PATHNAME } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '../../../shared/agent-launch/startup/opencode-startup-prompt'
import { CLAUDE_AGENT_VIEW_PATH } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import {
  normalizeRawHookBody,
  parseClaudeStatusLinePayload,
  readSingleHeader
} from './agent-hook-ingest-normalization'
import type {
  IngestHostBatchEvent,
  IngestHostPort,
  MainToIngestHostMessage
} from './agent-hook-ingest-protocol'
import {
  AGENT_TOOL_DECISION_HEADER,
  CLAUDE_PERMISSION_REQUEST_DECISION,
  CLAUDE_PRE_TOOL_USE_DECISION,
  endHttpResponse,
  IngestHostRpcChannel,
  INTERACTIVE_RPC_TIMEOUT_MS,
  PERMISSION_HOLD_TIMEOUT_MS
} from './agent-hook-ingest-rpc-channel'

const BATCH_FLUSH_DELAY_MS = 16
const BATCH_MAX_SIZE = 64

export function createAgentHookIngestHostRuntime(port: IngestHostPort): {
  dispose: () => void
} {
  let server: Server | null = null
  let token = ''
  let statusHooksEnabled = true
  let pluginWantsPreToolDecision = false
  let stopped = false

  const pendingBatch: IngestHostBatchEvent[] = []
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  const rpcChannel = new IngestHostRpcChannel(port, () => stopped)

  const clearFlushTimer = (): void => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
  }

  const flushBatch = (): void => {
    clearFlushTimer()
    if (pendingBatch.length === 0) {
      return
    }
    const events = pendingBatch.splice(0)
    try {
      port.postMessage({ type: 'batch', events })
    } catch {
      // Main port already closed; drop trailing events on teardown.
    }
  }

  const enqueueBatchEvent = (event: IngestHostBatchEvent): void => {
    if (stopped) {
      return
    }
    pendingBatch.push(event)
    if (pendingBatch.length >= BATCH_MAX_SIZE) {
      flushBatch()
      return
    }
    if (flushTimer === null) {
      flushTimer = setTimeout(flushBatch, BATCH_FLUSH_DELAY_MS)
    }
  }

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'POST') {
      endHttpResponse(res, 404)
      return
    }
    if (req.headers['x-orca-agent-hook-token'] !== token) {
      endHttpResponse(res, 403)
      return
    }
    let destroyedBySlowlorisCap = false
    req.setTimeout(HOOK_REQUEST_SLOWLORIS_MS, () => {
      destroyedBySlowlorisCap = true
      req.destroy()
    })
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    try {
      const body = await readRequestBody(req)
      if (stopped) {
        endHttpResponse(res, 204)
        return
      }
      if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
        flushBatch()
        rpcChannel.send(
          req,
          res,
          { kind: 'startup-prompt-claim', body },
          INTERACTIVE_RPC_TIMEOUT_MS
        )
        return
      }
      if (!statusHooksEnabled) {
        endHttpResponse(res, 404)
        return
      }
      if (pathname === CLAUDE_AGENT_VIEW_PATH) {
        flushBatch()
        rpcChannel.send(req, res, { kind: 'claude-agent-view', body }, INTERACTIVE_RPC_TIMEOUT_MS)
        return
      }
      if (pathname === CLAUDE_STATUSLINE_PATHNAME) {
        const parsed = parseClaudeStatusLinePayload(body)
        if (parsed) {
          enqueueBatchEvent({
            kind: 'claude-statusline',
            rateLimits: parsed.rateLimits,
            modelReport: parsed.modelReport
          })
        }
        endHttpResponse(res, 204)
        return
      }
      const source = resolveHookSource(pathname)
      if (!source) {
        endHttpResponse(res, 404)
        return
      }
      const normalizedBody = normalizeRawHookBody(body, req.headers)
      const decisionHeader = readSingleHeader(req.headers, AGENT_TOOL_DECISION_HEADER)
      const needsPermissionHold =
        source === 'claude' && decisionHeader === CLAUDE_PERMISSION_REQUEST_DECISION
      const needsPluginDecision =
        source === 'claude' &&
        decisionHeader === CLAUDE_PRE_TOOL_USE_DECISION &&
        pluginWantsPreToolDecision
      if (needsPermissionHold || needsPluginDecision) {
        flushBatch()
        rpcChannel.send(
          req,
          res,
          {
            kind: 'hook-decision',
            source,
            body: normalizedBody,
            ...(decisionHeader ? { decisionHeader } : {})
          },
          needsPermissionHold ? PERMISSION_HOLD_TIMEOUT_MS : INTERACTIVE_RPC_TIMEOUT_MS
        )
        return
      }
      enqueueBatchEvent({
        kind: 'hook',
        source,
        body: normalizedBody,
        ...(decisionHeader ? { decisionHeader } : {})
      })
      endHttpResponse(res, 204)
    } catch (error) {
      if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
        if (isHookRequestTruncatedError(error) && !destroyedBySlowlorisCap) {
          endHttpResponse(res, 503)
          return
        }
        endHttpResponse(res, 200, 'application/json', '{"allowed":false}')
        return
      }
      if (isHookRequestTruncatedError(error) && !destroyedBySlowlorisCap) {
        enqueueBatchEvent({
          kind: 'transport-interference',
          source: resolveHookSource(pathname) ?? null,
          bytesRead: error.bytesRead,
          contentLength: error.contentLength
        })
      }
      endHttpResponse(res, 204)
    }
  }

  const shutdown = (notifyStopped: boolean): void => {
    if (stopped) {
      return
    }
    stopped = true
    flushBatch()
    rpcChannel.drain()
    const activeServer = server
    server = null
    const postStopped = (): void => {
      if (!notifyStopped) {
        return
      }
      try {
        port.postMessage({ type: 'stopped' })
      } catch {
        // Port already closed.
      }
    }
    if (!activeServer) {
      postStopped()
      return
    }
    activeServer.close(postStopped)
  }

  port.on('message', (event) => {
    const message: MainToIngestHostMessage = event.data
    if (message.type === 'start') {
      if (stopped || server) {
        return
      }
      token = message.token
      statusHooksEnabled = message.statusHooksEnabled
      pluginWantsPreToolDecision = message.pluginWantsPreToolDecision
      const nextServer = createServer((req, res) => {
        void handleRequest(req, res)
      })
      server = nextServer
      void listenForAgentHooks(
        nextServer,
        0,
        () => !stopped && server === nextServer,
        () => {
          const address = nextServer.address()
          const boundPort = address && typeof address === 'object' ? address.port : 0
          if (boundPort > 0) {
            port.postMessage({ type: 'listening', port: boundPort })
          } else {
            port.postMessage({ type: 'start-error', message: 'Bound port unavailable' })
          }
        },
        (error) => {
          console.error('[agent-hooks-ingest-host] server error', error)
        }
      ).catch((error: unknown) => {
        if (server === nextServer) {
          server = null
        }
        try {
          port.postMessage({
            type: 'start-error',
            message: error instanceof Error ? error.message : String(error)
          })
        } catch {
          // Main port closed.
        }
      })
      return
    }
    if (message.type === 'config') {
      if (message.statusHooksEnabled !== undefined) {
        statusHooksEnabled = message.statusHooksEnabled
      }
      if (message.pluginWantsPreToolDecision !== undefined) {
        pluginWantsPreToolDecision = message.pluginWantsPreToolDecision
      }
      return
    }
    if (message.type === 'http-reply') {
      rpcChannel.settle(message.id, message.status, message.contentType, message.body)
      return
    }
    if (message.type === 'stop') {
      shutdown(true)
    }
  })
  port.start?.()

  return {
    dispose: () => shutdown(false)
  }
}
