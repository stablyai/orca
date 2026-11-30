import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { listenForAgentHooks } from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import {
  CLAUDE_STATUSLINE_PATHNAME,
  readClaudeStatusLineForm,
  readClaudeStatusLineRateLimits
} from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { readClaudeStatusLineModel } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'
import { readRequestBody } from '../../../shared/agent-hook-listener/request-body'
import { resolveHookSource } from '../../../shared/agent-hook-listener/source-routing'
import { HOOK_REQUEST_SLOWLORIS_MS } from '../../../shared/agent-hook-listener/listener-limits'
import { isHookRequestTruncatedError } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '../../../shared/agent-launch/startup/opencode-startup-prompt'
import { CLAUDE_AGENT_VIEW_PATH } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import {
  CLAUDE_PERMISSION_HOLD_BUDGET_MS,
  CLAUDE_PERMISSION_REQUEST_DECISION
} from '../../../shared/agent-hook-listener/transport/agent-hook-decision-headers'
import { AgentHookIngestBatcher } from './agent-hook-ingest-batcher'
import { normalizeIngestHookRequest } from './agent-hook-ingest-normalize'
import { IngestPendingRpcTable, sendIngestHttpResponse } from './agent-hook-ingest-rpc-table'
import {
  unwrapIngestPortMessage,
  type IngestHostMessagePort,
  type IngestHostToMainMessage,
  type MainToIngestHostMessage
} from './agent-hook-ingest-host-protocol'

const STANDARD_RPC_TIMEOUT_MS = 10_000
const PERMISSION_RPC_TIMEOUT_MS = CLAUDE_PERMISSION_HOLD_BUDGET_MS + 5_000

export type AgentHookIngestHttpRuntime = {
  dispose(): void
}

/**
 * Stateless HTTP ingest loop running inside the utility process. Parses and normalizes requests
 * off Electron main, forwards fire-and-forget events in coalesced batches over one MessagePort,
 * and bridges only blocking decision/registration routes via RPC.
 */
export function createAgentHookIngestHttpRuntime(
  port: IngestHostMessagePort,
  options?: { batchFlushMs?: number }
): AgentHookIngestHttpRuntime {
  let server: Server | null = null
  let token = ''
  let statusHooksEnabled = true
  let statusHookGeneration = 0
  let pluginPreToolUseDecisionWanted = false
  let stopped = false

  const post = (message: IngestHostToMainMessage): void => {
    try {
      port.postMessage(message)
    } catch {
      // Port already closed during shutdown.
    }
  }

  const batcher = new AgentHookIngestBatcher((items) => {
    post({ type: 'batch', items })
  }, options?.batchFlushMs)

  const rpcs = new IngestPendingRpcTable(
    (request) => post(request),
    (id) => post({ type: 'rpc-cancel', id })
  )

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'POST') {
      sendIngestHttpResponse(res, 404)
      return
    }
    if (req.headers['x-orca-agent-hook-token'] !== token) {
      sendIngestHttpResponse(res, 403)
      return
    }
    const requestGeneration = statusHookGeneration
    const isStatusCurrent = () =>
      !stopped && statusHooksEnabled && statusHookGeneration === requestGeneration
    let destroyedBySlowlorisCap = false
    req.setTimeout(HOOK_REQUEST_SLOWLORIS_MS, () => {
      destroyedBySlowlorisCap = true
      req.destroy()
    })
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    try {
      const body = await readRequestBody(req)
      if (stopped) {
        sendIngestHttpResponse(res, 204)
        return
      }
      if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
        batcher.flush()
        rpcs.dispatch(req, res, { kind: 'startup-prompt-claim', body }, STANDARD_RPC_TIMEOUT_MS, 200, '{"allowed":false}')
        return
      }
      if (!isStatusCurrent()) {
        sendIngestHttpResponse(res, 404)
        return
      }
      if (pathname === CLAUDE_AGENT_VIEW_PATH) {
        batcher.flush()
        rpcs.dispatch(
          req,
          res,
          { kind: 'claude-agent-view', body, statusHookGeneration: requestGeneration },
          STANDARD_RPC_TIMEOUT_MS,
          204
        )
        return
      }
      if (pathname === CLAUDE_STATUSLINE_PATHNAME) {
        const form = readClaudeStatusLineForm(body)
        if (form) {
          const statusLineEvent = readClaudeStatusLineRateLimits(form)
          const modelReport = readClaudeStatusLineModel(form)
          if (statusLineEvent || modelReport) {
            batcher.enqueue({
              kind: 'claude-statusline',
              statusLineEvent,
              modelReport,
              statusHookGeneration: requestGeneration
            })
          }
        }
        sendIngestHttpResponse(res, 204)
        return
      }
      const source = resolveHookSource(pathname)
      if (!source) {
        sendIngestHttpResponse(res, 404)
        return
      }
      const normalized = normalizeIngestHookRequest(
        source,
        body,
        req.headers,
        pluginPreToolUseDecisionWanted
      )
      if (normalized.drop) {
        sendIngestHttpResponse(res, 204)
        return
      }
      if (normalized.needsBlockingRpc) {
        const isPermissionHold = normalized.decisionHeader === CLAUDE_PERMISSION_REQUEST_DECISION
        batcher.flush()
        rpcs.dispatch(
          req,
          res,
          {
            kind: 'blocking-hook',
            source,
            hookBody: normalized.hookBody,
            ...(normalized.decisionHeader !== undefined
              ? { decisionHeader: normalized.decisionHeader }
              : {}),
            statusHookGeneration: requestGeneration
          },
          isPermissionHold ? PERMISSION_RPC_TIMEOUT_MS : STANDARD_RPC_TIMEOUT_MS,
          isPermissionHold ? 200 : 204,
          isPermissionHold ? '{}' : undefined
        )
        return
      }
      sendIngestHttpResponse(res, 204)
      batcher.enqueue({
        kind: 'hook',
        source,
        hookBody: normalized.hookBody,
        ...(normalized.decisionHeader !== undefined
          ? { decisionHeader: normalized.decisionHeader }
          : {}),
        statusHookGeneration: requestGeneration
      })
    } catch (error) {
      if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
        if (isHookRequestTruncatedError(error) && !destroyedBySlowlorisCap) {
          sendIngestHttpResponse(res, 503)
          return
        }
        sendIngestHttpResponse(res, 200, '{"allowed":false}')
        return
      }
      if (isHookRequestTruncatedError(error) && !destroyedBySlowlorisCap) {
        const err = error as Error & { code?: string }
        batcher.enqueue({
          kind: 'transport-interference',
          source: resolveHookSource(pathname) ?? null,
          errorName: err?.name ?? 'Error',
          errorMessage: err?.message ?? String(error),
          ...(typeof err?.code === 'string' ? { errorCode: err.code } : {})
        })
      }
      sendIngestHttpResponse(res, 204)
    }
  }

  const startServer = async (
    message: Extract<MainToIngestHostMessage, { type: 'start' }>
  ): Promise<void> => {
    token = message.token
    statusHooksEnabled = message.statusHooksEnabled
    statusHookGeneration = message.statusHookGeneration
    pluginPreToolUseDecisionWanted = message.pluginPreToolUseDecisionWanted
    const nextServer = createServer((req, res) => {
      void handleRequest(req, res)
    })
    server = nextServer
    try {
      await listenForAgentHooks(
        nextServer,
        0,
        () => !stopped && server === nextServer,
        () => {
          const address = nextServer.address()
          const boundPort = address && typeof address === 'object' ? address.port : 0
          if (boundPort > 0) {
            post({ type: 'ready', port: boundPort })
          } else {
            post({ type: 'start-error', message: 'Agent hook ingest host bound port 0' })
          }
        },
        (error) => console.error('[agent-hook-ingest-host] server error', error)
      )
    } catch (error) {
      server = null
      nextServer.close()
      post({
        type: 'start-error',
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const shutdown = (notifyMain: boolean): void => {
    if (stopped) {
      return
    }
    stopped = true
    batcher.flush()
    batcher.dispose()
    rpcs.drainAll()
    const activeServer = server
    server = null
    activeServer?.close()
    if (notifyMain) {
      post({ type: 'stopped' })
    }
  }

  const onMessage = (eventOrData: unknown): void => {
    const message = unwrapIngestPortMessage(eventOrData) as MainToIngestHostMessage | null
    if (!message || typeof message !== 'object' || !('type' in message)) {
      return
    }
    switch (message.type) {
      case 'start':
        void startServer(message)
        break
      case 'config':
        statusHooksEnabled = message.statusHooksEnabled
        statusHookGeneration = message.statusHookGeneration
        pluginPreToolUseDecisionWanted = message.pluginPreToolUseDecisionWanted
        break
      case 'rpc-reply':
        rpcs.settle(message.id, message.status, message.body, message.contentType)
        break
      case 'stop':
        shutdown(true)
        break
    }
  }

  const onClose = (): void => shutdown(false)
  port.on('message', onMessage)
  port.on('close', onClose)
  port.start?.()

  return {
    dispose: () => {
      port.off?.('message', onMessage)
      port.off?.('close', onClose)
      shutdown(false)
    }
  }
}
