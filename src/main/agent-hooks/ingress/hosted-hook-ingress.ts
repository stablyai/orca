import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import { HookRequestTruncatedError } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type { HookHttpHandler, HookHttpResponse } from './hook-http-request'
import {
  HOOK_INGRESS_REQUEST_CEILING_MS,
  type HookIngressInput,
  type HookIngressOutput,
  type HookIngressStart
} from './hook-ingress-protocol'

const BIND_TIMEOUT_MS = 5_000
const STOP_TIMEOUT_MS = 2_000

export type HookIngressServer = {
  readonly listening: boolean
  close: () => void
  whenClosed?: () => Promise<void>
  setStatusGeneration?: (generation: number) => void
}
type SpawnHookIngress = (start: HookIngressStart) => HostedWorkerThread
let spawnHookIngress: SpawnHookIngress | undefined

export function setHookIngressSpawner(spawn: SpawnHookIngress | undefined): void {
  spawnHookIngress = spawn
}

export function startHostedHookIngress({
  token,
  generation,
  onLost,
  ...handler
}: HookIngressStart &
  HookHttpHandler & {
    onLost: (error: Error) => void
  }): (HookIngressServer & { port: Promise<number> }) | null {
  if (!spawnHookIngress) {
    return null
  }
  let worker: HostedWorkerThread
  try {
    worker = spawnHookIngress({ token, generation })
  } catch {
    return null
  }
  const pending = new Map<number, (delivered: boolean) => void>()
  const ready = Promise.withResolvers<number>()
  const exited = Promise.withResolvers<void>()
  let active = true
  let listening = false
  let generationUpdate: { generation: number; deadline: NodeJS.Timeout } | undefined
  let stopTimeout: ReturnType<typeof setTimeout> | undefined
  const bindTimeout = setTimeout(
    () => lost(new Error('Hook ingress did not bind in time')),
    BIND_TIMEOUT_MS
  )

  function retire(drain: boolean): void {
    active = false
    listening = false
    clearTimeout(bindTimeout)
    clearTimeout(generationUpdate?.deadline)
    generationUpdate = undefined
    for (const finish of pending.values()) {
      finish(false)
    }
    const terminate = () => void worker.terminate().catch(() => {})
    stopTimeout = setTimeout(() => {
      terminate()
      exited.resolve()
    }, STOP_TIMEOUT_MS)
    if (drain) {
      try {
        worker.postMessage({ type: 'shutdown' } satisfies HookIngressInput)
        return
      } catch {
        // The worker can exit between the last reply and shutdown.
      }
    }
    terminate()
  }

  function lost(error: Error): void {
    if (active) {
      const wasListening = listening
      ready.reject(error)
      retire(false)
      if (wasListening) {
        void exited.promise.then(() => onLost(error))
      }
    }
  }

  function send(message: HookIngressInput): boolean {
    if (!active) {
      return false
    }
    try {
      worker.postMessage(message)
      return true
    } catch (error) {
      lost(error instanceof Error ? error : new Error(String(error)))
      return false
    }
  }

  worker.once('exit', (code: number) => {
    lost(new Error(`Hook ingress exited (${code})`))
    clearTimeout(stopTimeout)
    exited.resolve()
  })
  worker.on('error', lost)
  worker.on('message', (message: HookIngressOutput) => {
    if (!active) {
      return
    }
    switch (message.type) {
      case 'listening':
        clearTimeout(bindTimeout)
        listening = true
        ready.resolve(message.port)
        break
      case 'failed':
        lost(new Error(message.reason))
        break
      case 'generationApplied':
        if (generationUpdate?.generation === message.generation) {
          clearTimeout(generationUpdate.deadline)
          generationUpdate = undefined
        }
        break
      case 'diagnostics':
        if (message.droppedTools) {
          console.warn(
            `[agent-hooks] rejected ${message.droppedTools} tool events while ingress was full`
          )
        }
        for (const { source, bytesRead, contentLength, count } of message.truncated) {
          handler.onTruncated(
            source,
            new HookRequestTruncatedError(bytesRead, contentLength),
            count
          )
        }
        send({ type: 'diagnosticsReceived' })
        break
      case 'closed':
        pending.get(message.id)?.(message.delivered)
        break
      case 'request': {
        const { id, request } = message
        const nextGeneration = generationUpdate?.generation
        if (nextGeneration === request.statusGeneration + 1) {
          request.statusGeneration = nextGeneration
        }
        let replied = false
        let delivery: PromiseWithResolvers<boolean> | undefined
        const closeListeners: ((delivered: boolean) => void)[] = []
        const finish = (delivered: boolean): void => {
          if (pending.delete(id)) {
            clearTimeout(deadline)
            delivery?.resolve(delivered)
            closeListeners.forEach((listener) => listener(delivered))
          }
        }
        const deadline = setTimeout(() => finish(false), HOOK_INGRESS_REQUEST_CEILING_MS)
        deadline.unref()
        pending.set(id, finish)
        const response: HookHttpResponse = {
          permissionDeadline: request.permissionDeadline,
          async end(...args) {
            const confirm = args[2]
            if (replied || !pending.has(id)) {
              return false
            }
            replied = true
            delivery = confirm ? Promise.withResolvers<boolean>() : undefined
            const sent = send({ type: 'reply', id, args })
            if (!sent || !confirm) {
              finish(sent)
            }
            return delivery?.promise ?? sent
          },
          onClose(listener) {
            if (pending.has(id)) {
              closeListeners.push(listener)
            } else {
              listener(false)
            }
          },
          setTimeout: (ms) => {
            if (ms > 0 && request.permissionDeadline === undefined && pending.has(id)) {
              deadline.refresh()
            }
            send({ type: 'timeout', id, ms })
          }
        }
        void handler.onRequest(request, response).finally(() => send({ type: 'handled', id }))
        break
      }
    }
  })
  return {
    get listening() {
      return listening
    },
    port: ready.promise,
    close() {
      if (active) {
        ready.reject(new Error('Hook ingress closed before binding'))
        retire(listening)
      }
    },
    whenClosed: () => exited.promise,
    setStatusGeneration: (generation) => {
      if (send({ type: 'generation', generation })) {
        const deadline =
          generationUpdate?.deadline ??
          setTimeout(() => {
            lost(new Error('Hook ingress did not apply the status generation'))
          }, HOOK_INGRESS_REQUEST_CEILING_MS).unref()
        generationUpdate = { generation, deadline }
      }
    }
  }
}
