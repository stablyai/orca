import type { MessagePort } from 'node:worker_threads'
import {
  CLAUDE_STATUSLINE_PATHNAME,
  readClaudeStatusLineForm,
  readClaudeStatusLineRateLimits
} from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { readClaudeStatusLineModel } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'
import { listenForAgentHooks } from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import { readFirstString } from '../../../shared/agent-hook-listener/interactive-tool'
import { resolveHookSource } from '../../../shared/agent-hook-listener/source-routing'
import { parseAgentHookJson } from '../../../shared/agent-hook-listener/request-body'
import { hookToolEventPhase } from '../tool-events/agent-tool-call-reader'
import {
  createHookHttpServer,
  type HookHttpRequest,
  type HookHttpResponse
} from './hook-http-request'
import {
  HOOK_INGRESS_REQUEST_CEILING_MS,
  type HookIngressInput,
  type HookIngressOutput,
  type HookIngressStart
} from './hook-ingress-protocol'

// Each request body is capped at 1 MB. Reserve backlog capacity for lifecycle edges.
const MAX_CONNECTIONS = 64
const MAX_PENDING = 32
const MAX_IN_FLIGHT = 8
const MAX_PENDING_TOOLS = 8
const BUSY = { status: 503, retry: true } as const
const EVENT_FIELDS = ['hook_event_name', 'hookEventName', 'hook_type', 'hookType']

type Pending = {
  request?: HookHttpRequest
  response: HookHttpResponse
  done: (delivered: boolean) => void
  suppressClose: () => void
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
}

function isTool(request: HookHttpRequest): boolean {
  const source = resolveHookSource(request.pathname)
  const body = request.body
  if (!source || request.headers['x-orca-hook-decision'] || !body || typeof body !== 'object') {
    return false
  }
  try {
    let payload = 'payload' in body ? body.payload : body
    if (typeof payload === 'string') {
      payload = parseAgentHookJson(payload)
    }
    const fields = body as Record<string, unknown>
    return (
      !!payload &&
      typeof payload === 'object' &&
      hookToolEventPhase(
        source,
        readFirstString(fields, EVENT_FIELDS) ??
          readFirstString(payload as Record<string, unknown>, EVENT_FIELDS),
        payload as Record<string, unknown>
      ) !== null
    )
  } catch {
    return false
  }
}

export function serveHookIngress(port: MessagePort, start: HookIngressStart): void {
  let generation = start.generation
  let id = 0
  let toolCount = 0
  let droppedTools = 0
  let stopping = false
  let reportDeadline: ReturnType<typeof setTimeout> | undefined
  let truncated: Extract<HookIngressOutput, { type: 'diagnostics' }>['truncated']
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
    if (!reportDeadline && (droppedTools || truncated)) {
      reportDeadline = setTimeout(stalled, HOOK_INGRESS_REQUEST_CEILING_MS)
      reportDeadline.unref()
      send({ type: 'diagnostics', droppedTools, truncated })
      droppedTools = 0
      truncated = undefined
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
        const deadline = setTimeout(stalled, HOOK_INGRESS_REQUEST_CEILING_MS)
        deadline.unref()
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
        await response.end(BUSY)
        return
      }
      if (old) {
        const replaced = pending.get(old.id)
        replaced?.done(false)
        void replaced?.response.end({ status: 204 })
      }
      const keepWhenClosed =
        !request.headers['x-orca-hook-decision'] &&
        (request.pathname === CLAUDE_STATUSLINE_PATHNAME ||
          Boolean(resolveHookSource(request.pathname)))
      let replied = false
      const done = (delivered: boolean): void => {
        if (pending.delete(requestId)) {
          clearTimeout(deadline)
          if (queued.get(key)?.id === requestId) {
            queued.delete(key)
            toolCount -= Number(tool)
          } else if (!replied) {
            send({ type: 'closed', id: requestId, delivered })
          }
        }
      }
      const deadline = setTimeout(() => {
        done(false)
        void response.end(BUSY)
      }, HOOK_INGRESS_REQUEST_CEILING_MS)
      deadline.unref()
      // The body is complete; the bounded queue owns this reply until its deadline.
      response.setTimeout(0)
      pending.set(requestId, {
        response,
        request,
        done,
        suppressClose: () => {
          replied = true
        }
      })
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
      truncated = {
        source,
        bytesRead: error.bytesRead,
        contentLength: error.contentLength,
        count: (truncated?.count ?? 0) + 1
      }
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
          void slot?.response.end(BUSY)
          slot?.done(false)
        }
        server.close(() => port.close())
        return
      case 'generation':
        generation = message.generation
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
    }
    const slot = pending.get(message.id)
    if (message.type === 'timeout') {
      slot?.response.setTimeout(message.ms)
    } else if (slot) {
      if (!message.confirm) {
        slot.suppressClose()
      }
      void slot.response.end(message.reply, message.confirm).then(slot.done)
    }
  })
  void listenForAgentHooks(
    server,
    0,
    () => true,
    () => {
      const address = server.address()
      if (address && typeof address === 'object') {
        send({ type: 'listening', port: address.port })
      }
    },
    (error) => send({ type: 'failed', reason: error.message })
  ).catch((error: unknown) => {
    send({ type: 'failed', reason: error instanceof Error ? error.message : String(error) })
  })
}
