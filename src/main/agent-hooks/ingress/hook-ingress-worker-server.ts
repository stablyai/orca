import { parentPort, workerData, type MessagePort } from 'node:worker_threads'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { listenForAgentHooks } from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import {
  CLAUDE_STATUSLINE_PATHNAME,
  readClaudeStatusLineForm,
  readClaudeStatusLineRateLimits
} from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { readClaudeStatusLineModel } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'
import {
  parseJsonObjectString,
  readFirstString
} from '../../../shared/agent-hook-listener/interactive-tool'
import { resolveCopilotEventName } from '../../../shared/agent-hook-listener/providers/copilot/copilot-tool-fields'
import { resolveHookSource } from '../../../shared/agent-hook-listener/source-routing'
import { mergeAgentHookRequestHeaders } from '../../../shared/agent-hook-listener/hook-envelope'
import {
  TOOL_HOOK_BEFORE_EVENTS,
  TOOL_HOOK_AFTER_EVENTS
} from '../tool-events/agent-tool-call-reader'
import { normalizeHookEventName } from '../../../shared/agent-hook-listener/provider-event-names'
import {
  createHookHttpServer,
  type HookHttpRequest,
  type HookHttpResponse
} from './hook-http-request'
import {
  HOOK_INGRESS_REQUEST_CEILING_MS,
  hookIngressNow,
  type HookIngressInput,
  type HookIngressOutput,
  type HookIngressStart,
  type HookIngressTruncation
} from './hook-ingress-protocol'

// Each request body is capped at 1 MB. Reserve backlog capacity for lifecycle edges.
const MAX_CONNECTIONS = 64
const MAX_PENDING = 32
const MAX_IN_FLIGHT = 8
const MAX_PENDING_TOOLS = 8
const EVENT_FIELDS = ['hook_event_name', 'hookEventName', 'hook_type', 'hookType']

type Pending = {
  request?: HookHttpRequest
  response: HookHttpResponse
  deadline: NodeJS.Timeout
  permission: boolean
  done: (delivered: boolean) => void
  replied: boolean
}

function snapshotKey(request: HookHttpRequest): string | undefined {
  if (request.pathname !== CLAUDE_STATUSLINE_PATHNAME) {
    return
  }
  const form = readClaudeStatusLineForm(request.body)
  const model = form && readClaudeStatusLineModel(form)
  const rates = form && readClaudeStatusLineRateLimits(form)
  const session = model?.sessionId ?? rates?.sessionId
  if (session) {
    // A partial report must not evict a snapshot for a component it cannot update.
    return JSON.stringify([
      request.statusGeneration,
      session,
      model?.paneKey ?? rates?.paneKey,
      rates?.configDir,
      Boolean(model),
      Boolean(rates?.fiveHour),
      Boolean(rates?.sevenDay)
    ])
  }
  return undefined
}

function isTool({ pathname, body, headers }: HookHttpRequest): boolean {
  const source = resolveHookSource(pathname)
  const envelope =
    source && !headers['x-orca-hook-decision'] && mergeAgentHookRequestHeaders(body, headers)
  if (!source || !isRecord(envelope)) {
    return false
  }
  const payload =
    typeof envelope.payload === 'string'
      ? parseJsonObjectString(envelope.payload)
      : envelope.payload
  const nested = isRecord(payload) ? payload : {}
  const event = readFirstString(envelope, EVENT_FIELDS) ?? readFirstString(nested, EVENT_FIELDS)
  const name = normalizeHookEventName(
    source === 'copilot' ? resolveCopilotEventName(event, nested) : event
  )
  return TOOL_HOOK_BEFORE_EVENTS.has(name) || TOOL_HOOK_AFTER_EVENTS.has(name)
}

export function serveHookIngress(
  port: MessagePort,
  start: HookIngressStart
): ReturnType<typeof createHookHttpServer> {
  let generation = start.generation
  let id = 0
  let toolCount = 0
  let droppedTools = 0
  let stopping = false
  let reportDeadline: ReturnType<typeof setTimeout> | undefined
  const truncated = new Map<HookIngressTruncation['source'], HookIngressTruncation>()
  const queued = new Map<string | number, { id: number; tool: boolean }>()
  const pending = new Map<number, Pending>()
  const inFlight = new Map<number, ReturnType<typeof setTimeout>>()
  const send = (message: HookIngressOutput) => port.postMessage(message)

  function stalled(): void {
    if (!stopping) {
      stopping = true
      send({ type: 'failed', reason: 'Hook ingress consumer did not return credit' })
    }
  }

  function report(): void {
    if (!reportDeadline && (droppedTools || truncated.size)) {
      reportDeadline = setTimeout(stalled, HOOK_INGRESS_REQUEST_CEILING_MS).unref()
      send({ type: 'diagnostics', droppedTools, truncated: [...truncated.values()] })
      droppedTools = 0
      truncated.clear()
    }
  }

  function flush(): void {
    for (const [key, entry] of queued) {
      if (stopping || inFlight.size >= MAX_IN_FLIGHT) {
        return
      }
      queued.delete(key)
      toolCount -= Number(entry.tool)
      const slot = pending.get(entry.id)
      if (slot?.request) {
        // Permission hooks have an absolute sender deadline.
        if (!slot.permission) {
          slot.deadline.refresh()
        }
        const deadline = setTimeout(stalled, HOOK_INGRESS_REQUEST_CEILING_MS).unref()
        inFlight.set(entry.id, deadline)
        send({ type: 'request', id: entry.id, request: slot.request })
        slot.request = undefined
      }
    }
  }

  const server = createHookHttpServer({
    token: start.token,
    isCurrent: () => server.listening,
    statusGeneration: () => generation,
    async onRequest(request, response) {
      const permissionDeadline = request.permissionDeadline
      const permission = permissionDeadline !== undefined
      const expiresIn = permission
        ? permissionDeadline - hookIngressNow()
        : HOOK_INGRESS_REQUEST_CEILING_MS
      if (expiresIn <= 0) {
        await response.end(200, '{}')
        return
      }
      const requestId = ++id
      const delayed = inFlight.size >= MAX_IN_FLIGHT || queued.size > 0
      const key = (delayed ? snapshotKey(request) : undefined) ?? requestId
      const old = queued.get(key)
      const tool = delayed && isTool(request)
      if (
        stopping ||
        (!old && (queued.size >= MAX_PENDING || pending.size >= MAX_CONNECTIONS)) ||
        (tool && toolCount >= MAX_PENDING_TOOLS)
      ) {
        if (tool) {
          droppedTools += 1
          report()
        }
        await response.end(503)
        return
      }
      if (old) {
        const replaced = pending.get(old.id)
        replaced?.done(false)
        void replaced?.response.end(204)
      }
      const keepWhenClosed =
        !request.headers['x-orca-hook-decision'] &&
        (request.pathname === CLAUDE_STATUSLINE_PATHNAME ||
          Boolean(resolveHookSource(request.pathname)))
      const done = (delivered: boolean): void => {
        if (pending.delete(requestId)) {
          clearTimeout(slot.deadline)
          if (queued.get(key)?.id === requestId) {
            queued.delete(key)
            toolCount -= Number(tool)
          } else if (!slot.replied) {
            send({ type: 'closed', id: requestId, delivered })
          }
        }
      }
      response.setTimeout(0)
      const slot: Pending = {
        response,
        request,
        done,
        deadline: setTimeout(() => {
          done(false)
          void (permission ? response.end(200, '{}') : response.end(503))
        }, expiresIn).unref(),
        permission,
        replied: false
      }
      pending.set(requestId, slot)
      queued.set(key, { id: requestId, tool })
      toolCount += Number(tool)
      // Keep queued lifecycle updates across a disconnected sender; decisions require a live reply.
      response.onClose((delivered) => {
        if (queued.get(key)?.id !== requestId || !keepWhenClosed) {
          done(delivered)
        }
      })
      flush()
    },
    onTruncated(source, error) {
      truncated.set(source, {
        source,
        bytesRead: error.bytesRead,
        contentLength: error.contentLength,
        count: (truncated.get(source)?.count ?? 0) + 1
      })
      report()
    }
  })
  server.maxConnections = MAX_CONNECTIONS
  port.on('message', (message: HookIngressInput) => {
    switch (message.type) {
      case 'shutdown':
        stopping = true
        for (const { id: queuedId } of queued.values()) {
          const slot = pending.get(queuedId)
          void slot?.response.end(503)
          slot?.done(false)
        }
        server.close(() => port.close())
        return
      case 'generation':
        generation = message.generation
        send({ type: 'generationApplied', generation })
        return
      case 'diagnosticsReceived':
        clearTimeout(reportDeadline)
        reportDeadline = undefined
        report()
        return
      case 'handled':
        clearTimeout(inFlight.get(message.id))
        inFlight.delete(message.id)
        flush()
        return
      case 'timeout': {
        const slot = pending.get(message.id)
        if (slot && !slot.permission) {
          slot.deadline.refresh()
        }
        slot?.response.setTimeout(message.ms)
        return
      }
      case 'reply': {
        const slot = pending.get(message.id)
        if (slot) {
          slot.replied = !message.args[2]
          void slot.response.end(...message.args).then(slot.done)
        }
      }
    }
  })
  void listenForAgentHooks(
    server,
    0,
    () => true,
    (port) => send({ type: 'listening', port }),
    (error) => send({ type: 'failed', reason: error.message })
  ).catch((error: unknown) => {
    send({ type: 'failed', reason: error instanceof Error ? error.message : String(error) })
  })
  return server
}

const start: HookIngressStart | undefined = workerData
if (parentPort && typeof start?.token === 'string') {
  serveHookIngress(parentPort, start)
}
