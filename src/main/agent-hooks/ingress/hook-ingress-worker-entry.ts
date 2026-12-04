import { parentPort, workerData } from 'node:worker_threads'
import { listenForAgentHooks } from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import { createHookHttpServer, type HookHttpResponse } from './hook-http-request'
import {
  HOOK_INGRESS_REQUEST_CEILING_MS,
  type HookIngressInput,
  type HookIngressOutput,
  type HookIngressStart
} from './hook-ingress-protocol'

if (!parentPort) {
  throw new Error('Hook ingress requires a parent port')
}
const transport = parentPort
const { token, generation: initialGeneration } = workerData as HookIngressStart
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
  () => server.close(),
  (error) => {
    send({ type: 'failed', reason: error.message })
  }
)
  .then(() => {
    const address = server.address()
    if (address && typeof address === 'object') {
      send({ type: 'listening', port: address.port })
    }
  })
  .catch((error: unknown) => {
    send({ type: 'failed', reason: error instanceof Error ? error.message : String(error) })
  })
