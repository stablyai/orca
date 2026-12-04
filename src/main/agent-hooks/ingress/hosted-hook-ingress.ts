import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import { listenForAgentHooks } from '../../../shared/agent-hook-listener/transport/agent-hook-startup'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '../../../shared/agent-launch/startup/opencode-startup-prompt'
import { HookRequestTruncatedError } from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import {
  createHookHttpServer,
  type HookHttpRequestHandler,
  type HookHttpResponse
} from './hook-http-request'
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
type Handler = {
  onRequest: HookHttpRequestHandler
  onTruncated: (
    source: AgentHookSource | null,
    error: HookRequestTruncatedError,
    count?: number
  ) => void
}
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
  Handler & {
    onLost: (error: Error) => void
  }): (HookIngressServer & { port: Promise<number> }) | null {
  if (!spawnHookIngress) {
    return null
  }
  const worker = spawnHookIngress({ token, generation })
  const pending = new Map<number, (delivered: boolean) => void>()
  const ready = Promise.withResolvers<number>()
  const exited = Promise.withResolvers<void>()
  let active = true
  let listening = false
  let stopTimeout: ReturnType<typeof setTimeout> | undefined
  const bindTimeout = setTimeout(
    () => lost(new Error('Hook ingress did not bind in time')),
    BIND_TIMEOUT_MS
  )

  function retire(drain: boolean): void {
    active = false
    listening = false
    clearTimeout(bindTimeout)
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
        ready.resolve(message.port)
        break
      case 'failed':
        lost(new Error(message.reason))
        break
      case 'diagnostics':
        if (message.droppedTools) {
          console.warn(
            `[agent-hooks] rejected ${message.droppedTools} tool events while ingress was full`
          )
        }
        if (message.truncated) {
          const { source, bytesRead, contentLength, count } = message.truncated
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
        let replied = false
        let complete: ((delivered: boolean) => void) | undefined
        let onClose: ((delivered: boolean) => void) | undefined
        const finish = (delivered: boolean): void => {
          if (pending.delete(id)) {
            clearTimeout(deadline)
            complete?.(delivered)
            onClose?.(delivered)
          }
        }
        const deadline = setTimeout(() => finish(false), HOOK_INGRESS_REQUEST_CEILING_MS)
        deadline.unref()
        pending.set(id, finish)
        const response: HookHttpResponse = {
          async end(reply, confirm = false) {
            if (replied || !pending.has(id)) {
              return false
            }
            replied = true
            const sent = send({ type: 'reply', id, reply, confirm })
            if (sent && confirm) {
              return new Promise((resolve) => {
                complete = resolve
              })
            }
            finish(sent)
            return sent
          },
          onClose(listener) {
            if (pending.has(id)) {
              const previous = onClose
              onClose = previous
                ? (delivered) => {
                    previous(delivered)
                    listener(delivered)
                  }
                : listener
            } else {
              listener(false)
            }
          },
          setTimeout: (ms) => {
            send({ type: 'timeout', id, ms })
          }
        }
        void handler
          .onRequest(request, response)
          .catch(() =>
            response.end(
              request.pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH
                ? { status: 200, json: '{"allowed":false}' }
                : { status: 204 }
            )
          )
          .finally(() => {
            release?.()
            send({ type: 'handled', id })
          })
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
      send({ type: 'generation', generation })
    }
  }
}

export async function openHookIngress(
  options: Handler & {
    token: string
    isCurrent: () => boolean
    statusGeneration: () => number
    onBound: (port: number) => void
    onFallbackError: (error: unknown) => void
    setServer: (server: HookIngressServer) => void
  }
): Promise<void> {
  const bindLocal = async (port = 0): Promise<void> => {
    if (!options.isCurrent()) {
      return
    }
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
  let port = 0
  try {
    const hosted = startHostedHookIngress({
      ...options,
      generation: options.statusGeneration(),
      onLost: (error) => {
        console.warn('[agent-hooks] ingress host lost, restoring local listener', error)
        void bindLocal(port)
          .catch(() => bindLocal())
          .catch((fallback: unknown) => {
            if (options.isCurrent()) {
              options.onFallbackError(fallback)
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
    if (options.isCurrent()) {
      console.warn('[agent-hooks] ingress host unavailable', error)
    }
  }
  await bindLocal()
}
