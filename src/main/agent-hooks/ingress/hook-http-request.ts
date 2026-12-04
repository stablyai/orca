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

export type HookHttpRequest = {
  pathname: string
  headers: IncomingHttpHeaders
  body: unknown
  statusGeneration: number
}

export type HookHttpReply = {
  status: number
  json?: string
  retry?: true
}

export type HookHttpResponse = {
  end: (reply: HookHttpReply, confirm?: boolean) => Promise<boolean>
  onClose: (listener: (delivered: boolean) => void) => void
  setTimeout: (ms: number) => void
}

export type HookHttpRequestHandler = (
  request: HookHttpRequest,
  response: HookHttpResponse
) => Promise<void>

export function createHookHttpServer(options: {
  token: string
  isCurrent: () => boolean
  statusGeneration: () => number
  onRequest: HookHttpRequestHandler
  onTruncated: (source: AgentHookSource | null, error: HookRequestTruncatedError) => void
}): ReturnType<typeof createServer> {
  const receive = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const response = asHookResponse(req, res)
    if (req.method !== 'POST') {
      await response.end({ status: 404 })
      return
    }
    if (!isMatchingAgentHookToken(req.headers['x-orca-agent-hook-token'], options.token)) {
      await response.end({ status: 403 })
      return
    }
    const statusGeneration = options.statusGeneration()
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
        await response.end({ status: 204 })
        return
      }
      await options.onRequest({ pathname, headers: req.headers, body, statusGeneration }, response)
    } catch (error) {
      const externalTruncation = isHookRequestTruncatedError(error) && !slowloris
      if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
        await response.end(
          externalTruncation ? { status: 503 } : { status: 200, json: '{"allowed":false}' }
        )
        return
      }
      if (externalTruncation) {
        options.onTruncated(resolveHookSource(pathname) ?? null, error)
      }
      await response.end({ status: 204 })
    }
  }
  return createServer((req, res) => void receive(req, res))
}

function asHookResponse(req: IncomingMessage, res: ServerResponse): HookHttpResponse {
  return {
    end({ status, json, retry }, confirm) {
      if (res.writableEnded || res.destroyed) {
        return Promise.resolve(false)
      }
      const delivery = confirm
        ? new Promise<boolean>((resolve) => {
            res.once('finish', () => resolve(true))
            res.once('close', () => resolve(res.writableFinished))
          })
        : Promise.resolve(true)
      res.writeHead(
        status,
        retry
          ? { 'retry-after': '1', connection: 'close' }
          : json === undefined
            ? undefined
            : { 'content-type': 'application/json' }
      )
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
