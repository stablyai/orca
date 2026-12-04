import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '../../../shared/agent-launch/startup/opencode-startup-prompt'
import { HookRequestTruncatedError } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import {
  createHookHttpServer,
  type HookHttpRequestHandler,
  type HookHttpResponse
} from './hook-http-request'
import { listenForAgentHooks } from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import {
  HOOK_INGRESS_REQUEST_CEILING_MS,
  type HookIngressInput,
  type HookIngressOutput,
  type HookIngressStart
} from './hook-ingress-protocol'

const HOST_BIND_TIMEOUT_MS = 5_000
const HOST_SHUTDOWN_TIMEOUT_MS = 2_000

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

export function startHostedHookIngress(
  options: HookIngressStart & {
    onRequest: HookHttpRequestHandler
    onTruncated: (source: AgentHookSource | null, error: HookRequestTruncatedError) => void
    onLost: (error: Error) => void
  }
): (HookIngressServer & { port: Promise<number> }) | null {
  if (!spawnHookIngress) {
    return null
  }
  const worker = spawnHookIngress({ token: options.token, generation: options.generation })
  const pending = new Map<number, (delivered: boolean) => void>()
  let active = true
  let listening = false
  const port = Promise.withResolvers<number>()
  const closed = Promise.withResolvers<void>()
  let shutdownTimeout: ReturnType<typeof setTimeout> | undefined
  const bindTimeout = setTimeout(
    () => lose(new Error('Hook ingress did not bind in time')),
    HOST_BIND_TIMEOUT_MS
  )

  function close(graceful = true): void {
    if (!active) {
      return
    }
    const drain = listening && graceful
    active = false
    listening = false
    clearTimeout(bindTimeout)
    port.reject(new Error('Hook ingress closed before binding'))
    for (const settle of pending.values()) {
      settle(false)
    }
    if (drain) {
      try {
        worker.postMessage({ type: 'shutdown' } satisfies HookIngressInput)
        shutdownTimeout = setTimeout(forceClose, HOST_SHUTDOWN_TIMEOUT_MS)
        return
      } catch {
        // A closed port cannot drain.
      }
    }
    shutdownTimeout = setTimeout(() => closed.resolve(), HOST_SHUTDOWN_TIMEOUT_MS)
    void worker.terminate().catch(() => {})
  }

  function forceClose(): void {
    void worker.terminate().catch(() => {})
    closed.resolve()
  }

  function lose(error: Error): void {
    if (!active) {
      return
    }
    const wasListening = listening
    port.reject(error)
    close(false)
    if (wasListening) {
      void closed.promise.then(() => options.onLost(error))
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
      lose(error instanceof Error ? error : new Error(String(error)))
      return false
    }
  }

  worker.once('exit', (code: number) => {
    clearTimeout(shutdownTimeout)
    closed.resolve()
    lose(new Error(`Hook ingress exited (${code})`))
  })
  worker.on('error', lose)
  worker.on('message', (message: HookIngressOutput, release?: () => void) => {
    if (!active || message.type !== 'request') {
      release?.()
    }
    if (!active) {
      return
    }
    switch (message.type) {
      case 'listening':
        clearTimeout(bindTimeout)
        listening = true
        port.resolve(message.port)
        break
      case 'failed':
        lose(new Error(message.reason))
        break
      case 'truncated':
        options.onTruncated(
          message.source,
          new HookRequestTruncatedError(message.bytesRead, message.contentLength)
        )
        break
      case 'closed':
        pending.get(message.id)?.(message.delivered)
        break
      case 'request': {
        const { request, id } = message
        let delivery: PromiseWithResolvers<boolean> | undefined
        let listeners: ((delivered: boolean) => void)[] | undefined
        let closed = false
        let replied = false
        const settle = (delivered: boolean): void => {
          pending.delete(id)
          release?.()
          closed = true
          clearTimeout(deadline)
          delivery?.resolve(delivered)
          for (const listener of listeners ?? []) {
            listener(delivered)
          }
          listeners = undefined
        }
        const deadline = setTimeout(() => settle(false), HOOK_INGRESS_REQUEST_CEILING_MS)
        deadline.unref()
        pending.set(id, settle)
        const response: HookHttpResponse = {
          end(reply, confirm) {
            if (closed || replied) {
              return Promise.resolve(false)
            }
            replied = true
            if (confirm) {
              delivery = Promise.withResolvers<boolean>()
            }
            if (!send({ type: 'reply', id, reply, confirm: Boolean(confirm) })) {
              settle(false)
              return Promise.resolve(false)
            }
            if (delivery) {
              return delivery.promise
            }
            settle(true)
            return Promise.resolve(true)
          },
          onClose(listener) {
            if (closed) {
              listener(false)
            } else {
              ;(listeners ??= []).push(listener)
            }
          },
          setTimeout: (ms) => {
            send({ type: 'timeout', id, ms })
          }
        }
        void options
          .onRequest(request, response)
          .catch(() =>
            response.end(
              request.pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH
                ? { status: 200, json: '{"allowed":false}' }
                : { status: 204 }
            )
          )
          .finally(release)
        break
      }
    }
  })

  return {
    get listening() {
      return listening
    },
    port: port.promise,
    close,
    whenClosed: () => closed.promise,
    setStatusGeneration: (generation) => {
      send({ type: 'generation', generation })
    }
  }
}

export async function openHookIngress(options: {
  token: string
  isCurrent: () => boolean
  statusGeneration: () => number
  onRequest: HookHttpRequestHandler
  onTruncated: (source: AgentHookSource | null, error: HookRequestTruncatedError) => void
  onBound: (port: number) => void
  onFallbackError: (error: unknown) => void
  setServer: (server: HookIngressServer) => void
}): Promise<void> {
  const bindLocally = async (port: number): Promise<void> => {
    const server = createHookHttpServer(options)
    options.setServer(server)
    await listenForAgentHooks(
      server,
      port,
      options.isCurrent,
      () => {
        const address = server.address()
        if (address && typeof address === 'object') {
          options.onBound(address.port)
        }
      },
      (error) => console.error('[agent-hooks] server error', error)
    )
  }
  let hosted: ReturnType<typeof startHostedHookIngress> = null
  let port: number | undefined
  try {
    hosted = startHostedHookIngress({
      ...options,
      generation: options.statusGeneration(),
      onLost: (error) => {
        if (!options.isCurrent()) {
          return
        }
        console.warn('[agent-hooks] ingress host lost, restoring local listener', error)
        void bindLocally(port ?? 0)
          .catch(async () => {
            if (options.isCurrent()) {
              await bindLocally(0)
            }
          })
          .catch((fallbackError: unknown) => {
            if (options.isCurrent()) {
              options.onFallbackError(fallbackError)
            }
          })
      }
    })
    if (hosted) {
      options.setServer(hosted)
      port = await hosted.port
      if (options.isCurrent() && hosted.listening) {
        options.onBound(port)
      }
      return
    }
  } catch (error) {
    hosted?.close()
    if (options.isCurrent()) {
      console.warn('[agent-hooks] ingress host unavailable', error)
    }
  }
  if (options.isCurrent()) {
    await bindLocally(0)
  }
}
