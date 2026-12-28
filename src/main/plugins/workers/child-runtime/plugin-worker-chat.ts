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
  chatSendParamsSchema,
  chatStatusSchema,
  readChatConnected,
  readChatIncoming,
  readChatSendResult
} from '#shared/plugins/workers/plugin-chat-protocol'
import { PLUGIN_CHAT_APP_LIMIT } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import { pluginIdSchema } from '#shared/plugins/manifest/plugin-manifest-fields'
import { pluginWorkerLog } from '#shared/plugins/workers/plugin-host-protocol'
import type { PluginWorkerPendingHostCalls } from './plugin-worker-pending-host-calls'

type AnyFunction = (...args: unknown[]) => unknown

type Attempt = {
  stop: AbortController
  /** What `connect` returned, unchecked, so that whatever can be closed is closed. */
  opened: Promise<unknown>
  hide: (text: string) => string
  isOpen: boolean
  closing?: Promise<void>
}

export type PluginWorkerChat = {
  api: { register(id: string, app: unknown): void }
  /** The registered ids; later calls of `register` are refused. */
  finishRegistering(): string[]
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
  function chatFor(connection: string, hide: Attempt['hide']) {
    return Object.freeze({
      received(message: unknown): Promise<void> {
        const read = readChatIncoming(message)
        const taken = (
          'refusal' in read
            ? hostCall(CHAT_HOST_METHODS.refused, { connection, ...read }).catch(() => {
                throw new Error(`orca.chat could not read a message: ${read.refusal.detail}`)
              })
            : hostCall(CHAT_HOST_METHODS.received, { connection, message: read })
        ).then(() => undefined)
        // A refusal the plugin does not look at must not end its process.
        taken.catch(() => undefined)
        return taken
      },
      // Never rejects: plugins report a lost connection without waiting, also while it closes.
      async status(value: unknown): Promise<void> {
        const report = chatStatusSchema.safeParse(value)
        if (!report.success) {
          send(pluginWorkerLog('warn', 'orca.chat.status needs an object with a state'))
          return
        }
        const { state, text } = report.data
        await hostCall(CHAT_HOST_METHODS.status, {
          connection,
          report: { state, text: text === undefined ? undefined : hide(text) }
        }).catch(() => undefined)
      }
    })
  }

  async function connect(params: unknown, signal: AbortSignal): Promise<unknown> {
    const { connection, app, account, login, secretKeys } = chatConnectParamsSchema.parse(params)
    const hide = hidingSecrets(secretKeys.map((key) => login[key]))
    const chatApp = apps.get(app)
    if (!chatApp) {
      throw new Error(`no chat app is registered as ${app}`)
    }
    const stop = new AbortController()
    const opened = Promise.resolve().then(() =>
      chatApp.connect({
        account,
        login,
        chat: chatFor(connection, hide),
        signal: AbortSignal.any([signal, stop.signal])
      })
    )
    const attempt: Attempt = { stop, opened, hide, isOpen: false }
    attempts.set(connection, attempt)
    const live = await opened
    attempt.isOpen = true
    if (!hasFunction(live, 'send') || !hasFunction(live, 'close')) {
      throw new TypeError('connect() must return a connection with send() and close()')
    }
    return readChatConnected(live)
  }

  async function sendPost(params: unknown, signal: AbortSignal): Promise<unknown> {
    const { connection, post } = chatSendParamsSchema.parse(params)
    const attempt = attempts.get(connection)
    const live = await attempt?.opened
    if (!attempt || !hasFunction(live, 'send')) {
      throw new Error('the connection is closed')
    }
    const result = readChatSendResult(await live.send(post, signal))
    return result.kind === 'never' && result.text !== undefined
      ? { ...result, text: attempt.hide(result.text) }
      : result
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
      return [...apps.keys()]
    },
    owns: (method) => Object.values<string>(CHAT_HOST_METHODS).includes(method),
    read({ id, method, params }) {
      const run = handlers.get(method)
      if (!run) {
        return null
      }
      return async (signal) => {
        try {
          send(pluginResult(id, await run(params, signal)))
        } catch (error) {
          const hide = attempts.get(connectionOf(params))?.hide ?? ((text: string) => text)
          send(pluginFailure(id, pluginError('action_failed', hide(errorMessage(error)))))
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

/** Chat libraries like to put the address they called, with the token in it, into their errors. */
function hidingSecrets(values: (string | undefined)[]): (text: string) => string {
  const secrets = values
    .flatMap((value) => (value ? [value, encodeURIComponent(value)] : []))
    .toSorted((a, b) => b.length - a.length)
  return (text) => secrets.reduce((shown, secret) => shown.replaceAll(secret, '[hidden]'), text)
}

function connectionOf(params: unknown): string {
  return chatCloseParamsSchema.safeParse(params).data?.connection ?? ''
}

function hasFunction<K extends string>(value: unknown, name: K): value is Record<K, AnyFunction> {
  return (
    typeof value === 'object' && value !== null && typeof Reflect.get(value, name) === 'function'
  )
}
