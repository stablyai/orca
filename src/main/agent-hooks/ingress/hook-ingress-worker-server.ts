import type { MessagePort } from 'node:worker_threads'
import { listenForAgentHooks } from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import { createHookHttpServer, type HookHttpResponse } from './hook-http-request'
import {
  HOOK_INGRESS_REQUEST_CEILING_MS,
  type HookIngressInput,
  type HookIngressOutput,
  type HookIngressStart
} from './hook-ingress-protocol'

export function serveHookIngress(transport: MessagePort, start: HookIngressStart): void {
  const { token, generation: initialGeneration } = start
  let generation = initialGeneration
  let nextId = 0
  const responses = new Map<number, { response: HookHttpResponse; notifyClose: boolean }>()
  const send = (message: HookIngressOutput): void => transport.postMessage(message)
  const server = createHookHttpServer({
    token,
    isCurrent: () => server.listening,
    statusGeneration: () => generation,
    async onRequest(request, response) {
      const id = ++nextId
      const pending = { response, notifyClose: true }
      responses.set(id, pending)
      const close = (delivered: boolean) => {
        if (responses.delete(id)) {
          clearTimeout(deadline)
          if (pending.notifyClose) {
            send({ type: 'closed', id, delivered })
          }
        }
      }
      const deadline = setTimeout(() => {
        void response.end({ status: 204 })
        close(false)
      }, HOOK_INGRESS_REQUEST_CEILING_MS)
      deadline.unref()
      send({ type: 'request', id, request })
      response.onClose(close)
    },
    onTruncated: (source, error) =>
      send({
        type: 'truncated',
        source,
        bytesRead: error.bytesRead,
        contentLength: error.contentLength
      })
  })
  transport.on('message', (message: HookIngressInput) => {
    if (message.type === 'shutdown') {
      server.close(() => transport.close())
      return
    }
    if (message.type === 'generation') {
      generation = message.generation
      return
    }
    const pending = responses.get(message.id)
    if (!pending) {
      return
    }
    if (message.type === 'timeout') {
      pending.response.setTimeout(message.ms)
    } else {
      pending.notifyClose = message.confirm
      void pending.response.end(message.reply)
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
