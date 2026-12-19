// The host half of the MCP Apps protocol (SEP-1865): JSON-RPC over the frame's document link.

import {
  MCP_APP_PROTOCOL_VERSION,
  type McpAppToolResult
} from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  answerMcpAppExtraRequest,
  mcpAppExtraCapabilities,
  hostAccess,
  isHttpUrl
} from './mcp-app-host-extras'
import type { McpAppHost, McpAppHostOptions, McpAppHostContext } from './mcp-app-host-types'
import { createPreviewResourceGate } from '../../../../../shared/native-chat/mcp-apps/mcp-app-preview-resources'
import { jsonFitsBudget } from './mcp-app-json-budget'

// Measured in JSON characters: counting UTF-8 bytes would encode every message once more.
const MAX_MESSAGE_CHARS = 256 * 1024
// A download carries its file: the 25 MB the host saves, in base64, with room for the envelope.
const MAX_DOWNLOAD_MESSAGE_CHARS = 36 * 1024 * 1024
const MAX_PENDING_REQUESTS = 16
const TEARDOWN_TIMEOUT_MS = 2_000

type JsonRpcId = string | number
type Params = Record<string, unknown>

export type { McpAppHost, McpAppHostOptions, McpAppHostContext } from './mcp-app-host-types'

const isRecord = (value: unknown): value is Params =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isId = (value: unknown): value is JsonRpcId =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() !== '' ? error.message : 'Request failed.'
}

export function createMcpAppHost(options: McpAppHostOptions): McpAppHost {
  let initialized = false
  let disposed = false
  let toolCall: { input: unknown; result: McpAppToolResult | null; cancelled?: string } | null =
    null
  const resources = createPreviewResourceGate(options.readResource)
  let toolCallSent = false
  const pending = new Set<{ id: JsonRpcId; controller: AbortController }>()
  let sentContext: McpAppHostContext | null = null
  let nextHostRequest = 0
  let appDisplayModes: string[] | undefined
  const { extras, serverTools, serverResources, accessError } = hostAccess(options)
  const hostRequests = new Map<string, () => void>()

  const post = (message: unknown): void => {
    if (!disposed) {
      options.post(message)
    }
  }
  const notify = (method: string, params: unknown): void => post({ jsonrpc: '2.0', method, params })
  const respond = (id: JsonRpcId, result: unknown): void => post({ jsonrpc: '2.0', id, result })
  const fail = (id: JsonRpcId, code: number, message: string): void =>
    post({ jsonrpc: '2.0', id, error: { code, message } })

  const sendToolCall = (): void => {
    if (!initialized || !toolCall || toolCallSent || (!toolCall.result && !toolCall.cancelled)) {
      return
    }
    toolCallSent = true
    if (toolCall.result && !toolCall.result.isError && !toolCall.cancelled) {
      notify('ui/notifications/tool-input', {
        arguments: isRecord(toolCall.input) ? toolCall.input : {}
      })
    }
    if (toolCall.result) {
      notify('ui/notifications/tool-result', toolCall.result)
    } else if (toolCall.cancelled) {
      notify('ui/notifications/tool-cancelled', { reason: toolCall.cancelled })
    }
  }

  const answer = (id: JsonRpcId, run: (signal: AbortSignal) => Promise<unknown>): void => {
    if (pending.size >= MAX_PENDING_REQUESTS) {
      fail(id, -32000, 'Too many requests in flight.')
      return
    }
    const request = { id, controller: new AbortController() }
    pending.add(request)
    const settle = (send: () => void): void => {
      pending.delete(request)
      if (!request.controller.signal.aborted) {
        send()
      }
    }
    void run(request.controller.signal).then(
      (result) => settle(() => respond(id, result)),
      (error: unknown) => settle(() => fail(id, -32000, errorMessage(error)))
    )
  }

  const handleRequest = (
    id: JsonRpcId,
    method: string,
    params: Params,
    trackOpen?: (opening: Promise<void>) => void
  ): void => {
    if (
      method === 'ui/message' &&
      (!toolCall?.result || toolCall.result.isError || toolCall.cancelled)
    ) {
      fail(id, -32000, 'App messages require a successful tool result.')
      return
    }
    if (
      (method === 'tools/call' && !serverTools) ||
      (method === 'resources/read' && !serverResources)
    ) {
      fail(id, -32601, accessError)
      return
    }
    switch (method) {
      case 'ui/initialize': {
        const declared = isRecord(params.appCapabilities)
          ? params.appCapabilities.availableDisplayModes
          : undefined
        appDisplayModes = Array.isArray(declared)
          ? declared.filter((mode): mode is string => typeof mode === 'string')
          : undefined
        sentContext = options.hostContext()
        respond(id, {
          protocolVersion: MCP_APP_PROTOCOL_VERSION,
          hostInfo: { name: 'orca', version: options.appVersion },
          hostCapabilities: {
            openLinks: {},
            ...(serverTools && { serverTools: {} }),
            ...(serverResources && { serverResources: {} }),
            logging: {},
            ...mcpAppExtraCapabilities(extras),
            sandbox: options.csp ? { csp: options.csp } : {}
          },
          hostContext: sentContext
        })
        return
      }
      case 'ping':
        respond(id, {})
        return
      case 'tools/call': {
        const name = params.name
        const args = params.arguments ?? {}
        if (typeof name !== 'string' || name.trim() === '' || !isRecord(args)) {
          fail(id, -32602, 'tools/call needs a tool name and object arguments.')
          return
        }
        answer(id, (signal) => options.callTool(name, args, signal))
        return
      }
      case 'resources/read': {
        const uri = params.uri
        if (typeof uri !== 'string' || uri.trim() === '') {
          fail(id, -32602, 'resources/read needs a uri.')
          return
        }
        answer(id, (signal) => resources.read(uri, signal))
        return
      }
      case 'ui/open-link': {
        const url = params.url
        if (!isHttpUrl(url)) {
          fail(id, -32602, 'Only http(s) links can be opened.')
          return
        }
        answer(id, async (signal) => {
          const opening = options.openLink(url, signal)
          trackOpen?.(opening)
          await opening
          return {}
        })
        return
      }
      default: {
        const handled = answerMcpAppExtraRequest(
          method,
          params,
          extras,
          { current: () => options.hostContext().displayMode, appModes: () => appDisplayModes },
          {
            readResource: resources.read,
            answer: (run) => answer(id, run),
            fail: (code, message) => fail(id, code, message)
          }
        )
        if (!handled) {
          fail(id, -32601, `Method not found: ${method}`)
        }
      }
    }
  }

  const handleNotification = (method: string, params: Params): void => {
    if (method === 'notifications/cancelled' && isId(params.requestId)) {
      // The app dropped its response handler; keep the in-flight slot occupied until work settles.
      pending.forEach((request) => {
        if (request.id === params.requestId) {
          request.controller.abort()
        }
      })
    } else if (method === 'ui/notifications/initialized' && !initialized) {
      initialized = true
      sendToolCall()
      host.updateHostContext()
    } else if (method === 'ui/notifications/size-changed' && typeof params.height === 'number') {
      options.onSizeChanged(params.height)
    } else if (method === 'ui/notifications/request-teardown') {
      options.onRequestTeardown()
    }
  }

  const abortPending = (): void => {
    pending.forEach((request) => request.controller.abort())
    pending.clear()
  }

  const host: McpAppHost = {
    receive: (data, trackOpen) => {
      if (disposed || !isRecord(data) || data.jsonrpc !== '2.0') {
        return
      }
      const requestId = isId(data.id) && typeof data.method === 'string' ? data.id : undefined
      // Only teardown replies and cancellation can still affect this closing host.
      if (
        hostRequests.size &&
        typeof data.method === 'string' &&
        data.method !== 'notifications/cancelled'
      ) {
        if (requestId !== undefined) {
          fail(requestId, -32000, 'The app is closing.')
        }
        return
      }
      const limit =
        data.method === 'ui/download-file' ? MAX_DOWNLOAD_MESSAGE_CHARS : MAX_MESSAGE_CHARS
      let json = ''
      try {
        json = jsonFitsBudget(data, limit) ? JSON.stringify(data) : ''
      } catch {
        if (requestId !== undefined) {
          fail(requestId, -32602, 'Params must be JSON.')
        }
        return
      }
      if (json === '' || json.length > limit) {
        if (requestId !== undefined) {
          fail(requestId, -32600, 'Message too large.')
        }
        return
      }
      if (typeof data.method !== 'string') {
        const settle = isId(data.id) ? hostRequests.get(String(data.id)) : undefined
        if (settle && ('result' in data || 'error' in data)) {
          hostRequests.delete(String(data.id))
          settle()
        }
        return
      }
      // postMessage keeps `undefined`, which the RPC's JSON codec refuses; act on the JSON form.
      const parsed: unknown = JSON.parse(json)
      const params = isRecord(parsed) && isRecord(parsed.params) ? parsed.params : {}
      if (requestId !== undefined) {
        handleRequest(requestId, data.method, params, trackOpen)
      } else {
        handleNotification(data.method, params)
      }
    },
    setToolCall: (call) => {
      if (!toolCall?.result && !toolCall?.cancelled) {
        toolCall = call
        resources.update(call)
        sendToolCall()
      }
    },
    updateHostContext: () => {
      // Before initialization the app reads the context from the initialize answer.
      if (!initialized || !sentContext) {
        return
      }
      const next = options.hostContext()
      const sent: Params = sentContext
      const changes: Params = {}
      for (const [key, value] of Object.entries(next)) {
        if (JSON.stringify(value) !== JSON.stringify(sent[key])) {
          changes[key] = value
        }
      }
      sentContext = next
      if (Object.keys(changes).length > 0) {
        notify('ui/notifications/host-context-changed', changes)
      }
    },
    teardown: () =>
      new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const finish = (): void => {
          clearTimeout(timer)
          disposed = true
          abortPending()
          resolve()
        }
        // An app that never initialized has nothing to save and may not be listening.
        if (disposed || !initialized) {
          finish()
          return
        }
        const id = `orca-host-${nextHostRequest++}`
        hostRequests.set(id, finish)
        timer = setTimeout(() => {
          hostRequests.delete(id)
          finish()
        }, TEARDOWN_TIMEOUT_MS)
        post({ jsonrpc: '2.0', id, method: 'ui/resource-teardown', params: {} })
      }),
    dispose: () => {
      disposed = true
      abortPending()
      hostRequests.forEach((finish) => finish())
      hostRequests.clear()
    }
  }
  return host
}
