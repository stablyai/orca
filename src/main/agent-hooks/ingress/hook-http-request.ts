import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import { readRequestBody } from '../../../shared/agent-hook-listener/request-body'
import { resolveHookSource } from '../../../shared/agent-hook-listener/source-routing'
import { HOOK_REQUEST_SLOWLORIS_MS } from '../../../shared/agent-hook-listener/listener-limits'
import { isMatchingAgentHookToken } from '../../../shared/agent-hook-listener/transport/agent-hook-token-check'
import {
  isHookRequestTruncatedError,
  type HookRequestTruncatedError
} from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '../../../shared/agent-launch/startup/opencode-startup-prompt'
import {
  CLAUDE_PERMISSION_HOLD_BUDGET_MS,
  CLAUDE_PERMISSION_REQUEST_DECISION,
  hookIngressNow
} from './hook-ingress-protocol'

export type HookHttpRequest = {
  pathname: string
  headers: IncomingHttpHeaders
  body: unknown
  statusGeneration: number
  permissionDeadline?: number
}

export type HookHttpResponse = {
  permissionDeadline?: number
  end: (status: number, json?: string, confirm?: boolean, toolHooks?: boolean) => Promise<boolean>
  onClose: (listener: (delivered: boolean) => void) => void
  setTimeout: (ms: number) => void
}

export type HookHttpHandler = {
  onRequest: (request: HookHttpRequest, response: HookHttpResponse) => Promise<unknown>
  onTruncated: (
    source: AgentHookSource | null,
    error: HookRequestTruncatedError,
    count?: number
  ) => void
}

export function createHookHttpServer(
  options: HookHttpHandler & {
    token: string
    isCurrent: () => boolean
    statusGeneration: () => number
  }
): ReturnType<typeof createServer> {
  const receive = async (req: IncomingMessage, res: ServerResponse): Promise<unknown> => {
    const response = asHookResponse(req, res)
    if (req.method !== 'POST') {
      return response.end(404)
    }
    if (!isMatchingAgentHookToken(req.headers['x-orca-agent-hook-token'], options.token)) {
      return response.end(403)
    }
    const statusGeneration = options.statusGeneration()
    if (req.headers['x-orca-hook-decision'] === CLAUDE_PERMISSION_REQUEST_DECISION) {
      response.permissionDeadline = hookIngressNow() + CLAUDE_PERMISSION_HOLD_BUDGET_MS
    }
    let slowloris = false
    req.setTimeout(HOOK_REQUEST_SLOWLORIS_MS, () => {
      slowloris = true
      req.destroy()
    })
    let pathname = '/'
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      const body = await readRequestBody(req)
      if (!options.isCurrent()) {
        return await response.end(204)
      }
      return await options.onRequest(
        {
          pathname,
          headers: req.headers,
          body,
          statusGeneration,
          permissionDeadline: response.permissionDeadline
        },
        response
      )
    } catch (error) {
      const externalTruncation = isHookRequestTruncatedError(error) && !slowloris
      if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
        return externalTruncation ? response.end(503) : response.end(200, '{"allowed":false}')
      }
      if (externalTruncation) {
        options.onTruncated(resolveHookSource(pathname) ?? null, error)
      }
      return response.end(204)
    }
  }
  return createServer((req, res) => void receive(req, res))
}

function asHookResponse(req: IncomingMessage, res: ServerResponse): HookHttpResponse {
  return {
    end(status, json, confirm, toolHooks) {
      if (res.writableEnded || res.destroyed) {
        return Promise.resolve(false)
      }
      const delivery = confirm
        ? new Promise<boolean>((resolve) => {
            res.once('finish', () => resolve(true))
            res.once('close', () => resolve(res.writableFinished))
          })
        : Promise.resolve(true)
      if (toolHooks !== undefined) {
        res.setHeader('x-orca-tool-hooks', toolHooks ? '1' : '0')
      }
      res.writeHead(status, json === undefined ? undefined : { 'content-type': 'application/json' })
      res.end(json)
      return delivery
    },
    onClose(listener) {
      if (res.destroyed) {
        listener(res.writableFinished)
      } else {
        res.once('close', () => listener(res.writableFinished))
      }
    },
    setTimeout: (ms) => req.setTimeout(ms)
  }
}
