// The host half of the MCP Apps protocol (SEP-1865): JSON-RPC over the frame's document link.

import {
  MCP_APP_PROTOCOL_VERSION,
  type McpAppCsp,
  type McpAppToolResult
} from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  answerMcpAppExtraRequest,
  mcpAppExtraCapabilities,
  type McpAppDisplayMode,
  type McpAppHostExtras
} from './mcp-app-host-extras'
import { jsonFitsBudget } from './mcp-app-json-budget'

// Measured in JSON characters: counting UTF-8 bytes would encode every message once more.
const MAX_MESSAGE_CHARS = 256 * 1024
// A download carries its file: the 25 MB the host saves, in base64, with room for the envelope.
const MAX_DOWNLOAD_MESSAGE_CHARS = 36 * 1024 * 1024
const MAX_PENDING_REQUESTS = 16
const TEARDOWN_TIMEOUT_MS = 2_000

type JsonRpcId = string | number
type Params = Record<string, unknown>

export type McpAppHostContext = {
  theme: 'light' | 'dark'
  styles: { variables: Record<string, string> }
  displayMode: McpAppDisplayMode
  availableDisplayModes: McpAppDisplayMode[]
  /** `maxHeight` while the frame grows to the app's height; `height` when it fills a fixed box. */
  containerDimensions: { width: number; maxHeight: number } | { width: number; height: number }
  platform: 'desktop' | 'web'
  locale: string
  timeZone: string
  userAgent: string
  deviceCapabilities: { touch: boolean; hover: boolean }
  toolInfo?: { tool: Record<string, unknown> }
}

export type McpAppHostOptions = {
  appVersion: string
  csp: McpAppCsp | undefined
  post: (message: unknown) => void
  hostContext: () => McpAppHostContext
  callTool: (name: string, args: Params, signal?: AbortSignal) => Promise<McpAppToolResult>
  readResource: (uri: string) => Promise<unknown>
  openLink: (url: string) => Promise<void>
  onSizeChanged: (height: number) => void
  onRequestTeardown: () => void
  extras?: McpAppHostExtras
}

export type McpAppHost = {
  /** One message the app posted; the document link has already confirmed its sender. */
  receive: (data: unknown) => void
  setToolCall: (call: {
    input: unknown
    result: McpAppToolResult | null
    cancelled?: string
  }) => void
  updateHostContext: () => void
  /** Asks the app to wrap up (`ui/resource-teardown`), then disposes; bounded by a timeout. */
  teardown: () => Promise<void>
  dispose: () => void
}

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
  let toolCallSent = false
  const pending = new Set<{ id: JsonRpcId; controller: AbortController }>()
  let sentContext: McpAppHostContext | null = null
  let nextHostRequest = 0
  let appDisplayModes: string[] | undefined
  const extras = options.extras ?? {}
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
    if (!initialized || !toolCall || toolCallSent) {
      return
    }
    toolCallSent = true
    notify('ui/notifications/tool-input', {
      arguments: isRecord(toolCall.input) ? toolCall.input : {}
    })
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

  const handleRequest = (id: JsonRpcId, method: string, params: Params): void => {
    if (
      method === 'ui/message' &&
      (!toolCall?.result || toolCall.result.isError || toolCall.cancelled)
    ) {
      fail(id, -32000, 'App messages require a successful tool result.')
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
            serverTools: {},
            serverResources: {},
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
        answer(id, () => options.readResource(uri))
        return
      }
      case 'ui/open-link': {
        const url = params.url
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
          fail(id, -32602, 'Only http(s) links can be opened.')
          return
        }
        answer(id, () => options.openLink(url).then(() => ({})))
        return
      }
      default: {
        const handled = answerMcpAppExtraRequest(
          method,
          params,
          extras,
          { current: () => options.hostContext().displayMode, appModes: () => appDisplayModes },
          { answer: (run) => answer(id, run), fail: (code, message) => fail(id, code, message) }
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
    receive: (data) => {
      if (disposed || !isRecord(data) || data.jsonrpc !== '2.0') {
        return
      }
      const requestId = isId(data.id) && typeof data.method === 'string' ? data.id : undefined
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
        handleRequest(requestId, data.method, params)
      } else {
        handleNotification(data.method, params)
      }
    },
    setToolCall: (call) => {
      // A running call has no result yet; only its completion may replace it.
      if (!toolCall || !toolCallSent) {
        if (!toolCall?.result && !toolCall?.cancelled) {
          toolCall = call
        }
        sendToolCall()
        return
      }
      if (toolCall.result || toolCall.cancelled || (!call.result && !call.cancelled)) {
        return
      }
      toolCall = { ...call, input: toolCall.input }
      if (call.result) notify('ui/notifications/tool-result', call.result)
      else notify('ui/notifications/tool-cancelled', { reason: call.cancelled })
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
