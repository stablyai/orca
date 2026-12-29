import { errorMessage } from '#shared/errors/error-message'
import {
  pluginError,
  pluginFailure,
  pluginResult,
  type PluginEnvelope,
  type PluginRequest
} from '#shared/plugins/frames/plugin-protocol'
import {
  CHAT_CALL_TIMEOUT_MS,
  CHAT_HOST_METHODS,
  CHAT_OPTIONAL_CALLS,
  CHAT_WORKER_METHODS,
  chatCloseParamsSchema,
  chatConnectParamsSchema,
  chatOptionalCallParamsSchema,
  chatSendParamsSchema,
  chatStatusSchema,
  readChatConnected,
  readChatIncoming,
  readChatPlaceChange,
  readChatPress,
  readChatSendResult,
  type ChatOptionalCall,
  type ChatStatus
} from '#shared/plugins/workers/plugin-chat-protocol'
import { PLUGIN_CHAT_APP_LIMIT } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import { pluginIdSchema } from '#shared/plugins/manifest/plugin-manifest-fields'
import { pluginWorkerLog } from '#shared/plugins/workers/plugin-host-protocol'
import { chatConnectErrorText } from './plugin-chat-connect-error'
import {
  CHAT_SIGN_IN_HOST_METHODS,
  CHAT_SIGN_IN_METHOD
} from '#shared/plugins/workers/plugin-chat-sign-in-protocol'
import { runPluginSignIn } from './plugin-worker-chat-sign-in'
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
  finishRegistering(): { chatApps: string[]; chatSignIns: string[] }
  /** A call that only `orca.chat` itself may make. */
  owns(method: string): boolean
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
  const attempts = new Map<string, Attempt>()
  let registering = true

  // Only the known fields leave this process: a library's own object may hold what cannot be sent.
  function chatFor(connection: string) {
    const pass = (read: ReturnType<typeof readChatIncoming>): Promise<unknown> =>
      'refusal' in read
        ? hostCall(CHAT_HOST_METHODS.refused, { connection, ...read }).catch(() => {
            throw new Error(`orca.chat could not read a message: ${read.refusal.detail}`)
          })
        : hostCall(CHAT_HOST_METHODS.received, { connection, message: read })
    /** Settles once the message before is on its way. Stays rejected: nothing gets past a lost one. */
    let line: Promise<unknown> = Promise.resolve()
    let waiting = 0

    function inTurn<T>(ready: T | Promise<T>, go: (value: T) => Promise<unknown>): Promise<void> {
      let taken: Promise<unknown>
      if (waiting === 0 && !(ready instanceof Promise)) {
        taken = go(ready)
      } else {
        waiting += 1
        // In an object, as the line does not wait until Orca has it.
        const sent = Promise.all([ready, line]).then(([value]) => {
          waiting -= 1
          return { taken: go(value) }
        })
        line = sent
        taken = sent.then((passed) => passed.taken)
      }
      const done = taken.then(() => undefined)
      // A refusal the plugin does not look at must not end its process.
      done.catch(() => undefined)
      return done
    }

    async function whenReady(
      message: Promise<unknown>
    ): Promise<ReturnType<typeof readChatIncoming>> {
      const late = Promise.withResolvers<never>()
      const timer = setTimeout(
        () => late.reject(new Error('a message was not ready in time')),
        CHAT_CALL_TIMEOUT_MS
      )
      try {
        return readChatIncoming(await Promise.race([message, late.promise]))
      } catch (error) {
        const report = { state: 'disconnected', text: errorMessage(error) }
        void hostCall(CHAT_HOST_METHODS.status, { connection, report }).catch(() => undefined)
        throw error
      } finally {
        clearTimeout(timer)
      }
    }

    return Object.freeze({
      received(message: unknown): Promise<void> {
        const isReady = !(message instanceof Promise)
        return inTurn(isReady ? readChatIncoming(message) : whenReady(message), pass)
      },
      // Async, so that a change it cannot read rejects; it still takes its turn at once.
      async chatChanged(value: unknown): Promise<void> {
        await inTurn(readChatPlaceChange(value), (change) =>
          hostCall(CHAT_HOST_METHODS.chatChanged, { connection, change })
        )
      },
      async pressed(press: unknown): Promise<unknown> {
        return hostCall(CHAT_HOST_METHODS.pressed, { connection, press: readChatPress(press) })
      },
      // Never rejects: plugins report a lost connection without waiting, also while it closes.
      async status(value: unknown): Promise<void> {
        let report: ChatStatus
        try {
          report = chatStatusSchema.parse(value)
        } catch {
          send(pluginWorkerLog('warn', 'orca.chat.status needs an object with a state'))
          return
        }
        await hostCall(CHAT_HOST_METHODS.status, { connection, report }).catch(() => undefined)
      }
    })
  }

  async function connect(params: unknown, signal: AbortSignal): Promise<unknown> {
    const { connection, app, account, login, seen } = chatConnectParamsSchema.parse(params)
    const chatApp = apps.get(app)
    if (!chatApp) {
      throw new Error(`no chat app is registered as ${app}`)
    }
    const stop = new AbortController()
    const opened = Promise.resolve().then(() =>
      chatApp.connect({
        account,
        login,
        ...(seen ? { seen } : {}),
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
    const can = CHAT_OPTIONAL_CALLS.filter((name) => hasFunction(live, name))
    return { ...readChatConnected(live), can }
  }

  async function sendPost(params: unknown, signal: AbortSignal): Promise<unknown> {
    const { connection, post } = chatSendParamsSchema.parse(params)
    const live = await attempts.get(connection)?.opened
    if (!hasFunction(live, 'send')) {
      throw new Error('the connection is closed')
    }
    return readChatSendResult(await live.send(post, signal))
  }

  const optional =
    (name: ChatOptionalCall) =>
    async (params: unknown, signal: AbortSignal): Promise<unknown> => {
      const { connection, args } = chatOptionalCallParamsSchema.parse(params)
      const live = await attempts.get(connection)?.opened
      if (!hasFunction(live, name)) {
        throw new Error(`the connection has no ${name}`)
      }
      return readChatSendResult(await live[name](...args, signal))
    }

  function close(connection: string): Promise<void> {
    const attempt = attempts.get(connection)
    if (!attempt) {
      return Promise.resolve()
    }
    attempt.closing ??= closeAttempt(attempt).then(() => void attempts.delete(connection))
    return attempt.closing
  }

  const handlers = new Map<string, (params: unknown, signal: AbortSignal) => Promise<unknown>>([
    [CHAT_WORKER_METHODS.connect, connect],
    [CHAT_WORKER_METHODS.send, sendPost],
    [
      CHAT_SIGN_IN_METHOD,
      (params, signal) =>
        runPluginSignIn(
          params,
          signal,
          (id) => {
            const app = apps.get(id)
            return hasFunction(app, 'signIn') ? (input) => app.signIn(input) : null
          },
          hostCalls
        )
    ],
    ...CHAT_OPTIONAL_CALLS.map((name) => [CHAT_WORKER_METHODS[name], optional(name)] as const),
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
        if (!pluginIdSchema.safeParse(id).success || !hasFunction(app, 'connect')) {
          throw new TypeError('orca.chat.register needs an id and an object with connect()')
        }
        if (apps.size >= PLUGIN_CHAT_APP_LIMIT) {
          throw new Error(`orca.chat.register: at most ${PLUGIN_CHAT_APP_LIMIT} chat apps`)
        }
        if (apps.has(id)) {
          throw new Error(`orca.chat.register: ${id} is already registered`)
        }
        apps.set(id, app)
      }
    }),
    finishRegistering() {
      registering = false
      const chatApps = [...apps.keys()]
      return { chatApps, chatSignIns: chatApps.filter((id) => hasFunction(apps.get(id), 'signIn')) }
    },
    owns: (method) =>
      Object.values<string>({ ...CHAT_HOST_METHODS, ...CHAT_SIGN_IN_HOST_METHODS }).includes(
        method
      ),
    read({ id, method, params }) {
      const run = handlers.get(method)
      if (!run) {
        return null
      }
      return async (signal) => {
        try {
          send(pluginResult(id, await run(params, signal)))
        } catch (error) {
          const text =
            method === CHAT_WORKER_METHODS.connect || method === CHAT_SIGN_IN_METHOD
              ? chatConnectErrorText(error)
              : errorMessage(error)
          send(pluginFailure(id, pluginError('action_failed', text)))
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
  const live = await opened.then(
    (value) => ({ value }),
    () => null
  )
  if (!live) {
    return
  }
  if (!hasFunction(live.value, 'close')) {
    throw new TypeError('connect() returned something that cannot be closed')
  }
  await live.value.close()
}

function hasFunction<K extends string>(value: unknown, name: K): value is Record<K, AnyFunction> {
  return (
    typeof value === 'object' && value !== null && typeof Reflect.get(value, name) === 'function'
  )
}
