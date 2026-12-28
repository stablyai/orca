import { errorMessage } from '#shared/errors/error-message'
import {
  pluginError,
  pluginFailure,
  pluginResult,
  type PluginEnvelope,
  type PluginRequest
} from '#shared/plugins/frames/plugin-protocol'
import {
  CHAT_HOST_METHODS,
  CHAT_WORKER_METHODS,
  chatCloseParamsSchema,
  chatConnectParamsSchema,
  chatSendParamsSchema
} from '#shared/plugins/workers/plugin-chat-protocol'
import type { PluginWorkerPendingHostCalls } from './plugin-worker-pending-host-calls'

type AnyFunction = (...args: unknown[]) => unknown

type Attempt = {
  stop: AbortController
  /** What `connect` returned, unchecked, so that whatever can be closed is closed. */
  opened: Promise<unknown>
  isOpen: boolean
  closing?: Promise<void>
}

export type PluginWorkerChat = {
  api: { register(id: string, app: unknown): void }
  /** The registered ids; later calls of `register` are refused. */
  finishRegistering(): string[]
  /** Null when it is not a request for `orca.chat`; else what runs and answers it. */
  read(request: PluginRequest): ((signal: AbortSignal) => Promise<void>) | null
  closeAll(): Promise<void>
}

/** The worker's half of `orca.chat`: the plugin's functions stay here, Orca names a connection. */
export function createPluginWorkerChat(
  send: (message: PluginEnvelope) => void,
  hostCalls: Pick<PluginWorkerPendingHostCalls, 'call'>
): PluginWorkerChat {
  const hostCall = (method: string, params: unknown): Promise<unknown> =>
    hostCalls.call(method, params, undefined)
  const apps = new Map<string, { connect: AnyFunction }>()
  const attempts = new Map<number, Attempt>()
  let registering = true

  function chatFor(connection: number) {
    return Object.freeze({
      received(message: unknown): Promise<void> {
        const taken = hostCall(CHAT_HOST_METHODS.received, { connection, message }).then(
          () => undefined
        )
        // A refusal the plugin does not look at must not end its process.
        taken.catch(() => undefined)
        return taken
      },
      // Never rejects: plugins report a lost connection without waiting, also while it closes.
      status: (report: unknown): Promise<void> =>
        hostCall(CHAT_HOST_METHODS.status, { connection, report }).then(
          () => undefined,
          () => undefined
        )
    })
  }

  async function connect(params: unknown, signal: AbortSignal): Promise<unknown> {
    const { connection, app, account, login } = chatConnectParamsSchema.parse(params)
    const chatApp = apps.get(app)
    if (!chatApp) {
      throw new Error(`no chat app is registered as ${app}`)
    }
    const stop = new AbortController()
    const opened = Promise.resolve().then(() =>
      chatApp.connect({
        account,
        login,
        chat: chatFor(connection),
        signal: AbortSignal.any([signal, stop.signal])
      })
    )
    const attempt: Attempt = { stop, opened, isOpen: false }
    attempts.set(connection, attempt)
    const live = await opened
    attempt.isOpen = true
    if (!hasFunction(live, 'send') || !hasFunction(live, 'close')) {
      throw new TypeError('connect() must return a connection with send() and close()')
    }
    return {
      me: Reflect.get(live, 'me'),
      server: Reflect.get(live, 'server'),
      limits: Reflect.get(live, 'limits')
    }
  }

  async function sendPost(params: unknown, signal: AbortSignal): Promise<unknown> {
    const { connection, post } = chatSendParamsSchema.parse(params)
    const live = await attempts.get(connection)?.opened
    if (!hasFunction(live, 'send')) {
      throw new Error('the connection is closed')
    }
    return live.send(post, signal)
  }

  function close(connection: number): Promise<void> {
    const attempt = attempts.get(connection)
    if (!attempt) {
      return Promise.resolve()
    }
    attempt.closing ??= closeAttempt(attempt).finally(() => attempts.delete(connection))
    return attempt.closing
  }

  const handlers = new Map<string, (params: unknown, signal: AbortSignal) => Promise<unknown>>([
    [CHAT_WORKER_METHODS.connect, connect],
    [CHAT_WORKER_METHODS.send, sendPost],
    [
      CHAT_WORKER_METHODS.close,
      async (params) => close(chatCloseParamsSchema.parse(params).connection)
    ]
  ])

  return {
    api: Object.freeze({
      register(id: string, app: unknown): void {
        if (!registering) {
          throw new Error('orca.chat.register: call it inside activate')
        }
        if (typeof id !== 'string' || !hasFunction(app, 'connect')) {
          throw new TypeError('orca.chat.register needs an id and an object with connect()')
        }
        if (apps.has(id)) {
          throw new Error(`orca.chat.register: ${id} is already registered`)
        }
        apps.set(id, app)
      }
    }),
    finishRegistering() {
      registering = false
      return [...apps.keys()]
    },
    read({ id, method, params }) {
      const run = handlers.get(method)
      if (!run) {
        return null
      }
      return async (signal) => {
        try {
          send(pluginResult(id, await run(params, signal)))
        } catch (error) {
          send(pluginFailure(id, pluginError('action_failed', errorMessage(error))))
        }
      }
    },
    async closeAll() {
      await Promise.allSettled([...attempts.keys()].map(close))
    }
  }
}

async function closeAttempt({ stop, opened, isOpen }: Attempt): Promise<void> {
  if (!isOpen) {
    // Only while `connect` runs: an open connection is ended by its own `close`.
    stop.abort()
  }
  // Waits for a connect that ignores its signal: what it opens in the end must not stay open.
  const live = await opened.catch(() => null)
  if (hasFunction(live, 'close')) {
    await live.close()
  }
}

function hasFunction<K extends string>(value: unknown, name: K): value is Record<K, AnyFunction> {
  return (
    typeof value === 'object' && value !== null && typeof Reflect.get(value, name) === 'function'
  )
}
