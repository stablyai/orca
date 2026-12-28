import type { z } from 'zod'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { errorMessage } from '#shared/errors/error-message'
import {
  normalizePluginErrorCode,
  type PluginErrorCode,
  type PluginHostCallOutcome
} from '#shared/plugins/frames/plugin-protocol'
import {
  CHAT_CALL_TIMEOUT_MS,
  CHAT_CLOSE_TIMEOUT_MS,
  CHAT_CONNECT_TIMEOUT_MS,
  CHAT_HOST_METHODS,
  CHAT_WORKER_METHODS,
  chatConnectedSchema,
  chatReceivedParamsSchema,
  chatStatusParamsSchema,
  readChatSendResult,
  type ChatConnected,
  type ChatIncoming,
  type ChatLogin,
  type ChatOutgoing,
  type ChatSendResult,
  type ChatStatus
} from '#shared/plugins/workers/plugin-chat-protocol'
import type { PluginWorkerLogSink } from './plugin-host-process-types'
import {
  requestError,
  sendPluginWorkerRequest,
  type PluginWorkerRequestChannel
} from './plugin-worker-requests'

const MAX_WAITING_MESSAGES = 10_000
const MAX_WAITING_CHARACTERS = 32 * 1024 * 1024

/** What Orca does with what a connection reports. */
export type PluginChatListener = {
  /** In order for each chat. Resolves once the message is decided on and, if needed, saved. */
  received(message: ChatIncoming): Promise<void>
  /** At once, also while still connecting. */
  status(report: ChatStatus): void
  /** Only after `connect`: Orca takes nothing more from this connection. It still has to be
   *  closed. */
  ended(reason: string): void
}

export type PluginChatConnectInput = {
  /** The id in `contributes.chatApps`. */
  app: string
  account: string
  login: ChatLogin
  /** Keys of `login` whose values are kept out of error texts and the log. */
  secretKeys: readonly string[]
  /** Gives up connecting; an open connection is ended by `close`. */
  signal?: AbortSignal
  listener: PluginChatListener
}

export type PluginChatConnection = ChatConnected & {
  /** Lets `received` begin, once it is clear that this is the right bot. */
  start(): void
  /** Never rejects. `later` without a wait: the connection was gone before anything was sent. */
  send(post: ChatOutgoing): Promise<ChatSendResult>
  /** Resolves once nothing of the connection is left, neither there nor in `received` here. */
  close(): Promise<void>
}

type Live = {
  id: number
  input: PluginChatConnectInput
  /** Messages wait for it, from the first moment of `connect` on. */
  started: PromiseWithResolvers<void>
  opened: boolean
  over: boolean
  full: boolean
  chats: Map<string, Promise<void>>
  waiting: { messages: number; characters: number }
  closing: Promise<void> | null
  /** Fires once it is closed: a post still without an answer will not get one. */
  gone: AbortController
}

/** Orca's half of `orca.chat` for one worker process. */
export function createPluginWorkerChatConnections(
  channel: PluginWorkerRequestChannel,
  /** Ends the process; the supervisor starts it again. */
  killWorker: () => void,
  log: PluginWorkerLogSink
) {
  const request = (
    name: keyof typeof CHAT_WORKER_METHODS,
    params: unknown,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<unknown> =>
    sendPluginWorkerRequest(channel, CHAT_WORKER_METHODS[name], params, timeoutMs, name, signal)
  const connections = new Map<number, Live>()
  let nextId = 0

  function end(live: Live, reason: string): void {
    if (!live.over) {
      live.over = true
      live.started.resolve()
      if (live.opened) {
        live.input.listener.ended(reason)
      }
    }
  }

  function close(live: Live): Promise<void> {
    live.over = true
    live.started.resolve()
    live.closing ??= (async () => {
      try {
        await request('close', { connection: live.id }, CHAT_CLOSE_TIMEOUT_MS)
      } catch (error) {
        if (errorCode(error) === 'timeout') {
          // Left alone, it could stay connected beside the next connection.
          log('error', `${live.input.app}: a connection did not close in time; ending the plugin`)
          killWorker()
        } else if (errorCode(error) !== 'unavailable') {
          log('warn', `${live.input.app}: close failed: ${withoutSecrets(live.input, error)}`)
        }
      }
      live.gone.abort()
      await Promise.all(live.chats.values())
      connections.delete(live.id)
    })()
    return live.closing
  }

  async function send(live: Live, post: ChatOutgoing): Promise<ChatSendResult> {
    if (live.over) {
      return { kind: 'later' }
    }
    try {
      return readChatSendResult(
        await request('send', { connection: live.id, post }, CHAT_CALL_TIMEOUT_MS, live.gone.signal)
      )
    } catch (error) {
      log('warn', `${live.input.app}: send failed: ${withoutSecrets(live.input, error)}`)
      return { kind: 'unknown' }
    }
  }

  async function received(live: Live, message: ChatIncoming): Promise<PluginHostCallOutcome> {
    const { waiting, chats } = live
    if (live.full) {
      return CLOSED
    }
    const characters = message.text.length + (message.replyTo?.text?.length ?? 0)
    if (
      waiting.messages >= MAX_WAITING_MESSAGES ||
      waiting.characters + characters > MAX_WAITING_CHARACTERS
    ) {
      live.full = true
      // What already waits is still taken, so that connecting again gets further each time.
      void Promise.all(chats.values()).then(() => end(live, 'too many messages at once'))
      return refused('rate_limited', 'too many messages are waiting')
    }
    waiting.messages += 1
    waiting.characters += characters
    try {
      const taken = await runKeyedSerializedOperation(chats, message.chat.id, async () => {
        await live.started.promise
        if (live.over) {
          return false
        }
        try {
          await live.input.listener.received(message)
        } catch (error) {
          // Inside the queue, so that no later message of this chat gets past the lost one.
          end(live, `a message could not be taken: ${errorMessage(error)}`)
          return false
        }
        return true
      })
      return taken ? { ok: true, value: null } : CLOSED
    } finally {
      waiting.messages -= 1
      waiting.characters -= characters
    }
  }

  /** Reads one call of the plugin, or says in its log why Orca did not take it. */
  function read<T extends { connection: number }>(
    method: string,
    schema: z.ZodType<T>,
    params: unknown
  ): { live: Live; params: T } | { refusal: PluginHostCallOutcome } {
    const parsed = schema.safeParse(params)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const reason = `${issue?.path.slice(1).join('.') || '(root)'}: ${issue?.message ?? 'invalid'}`
      log('warn', `orca.${method} was not taken: ${reason}`)
      return { refusal: refused('invalid_params', reason) }
    }
    const live = connections.get(parsed.data.connection)
    return !live || live.over ? { refusal: CLOSED } : { live, params: parsed.data }
  }

  return {
    /** Rejects when the plugin did not connect; by then nothing of the try is left. */
    async connect(input: PluginChatConnectInput): Promise<PluginChatConnection> {
      const live: Live = {
        id: nextId++,
        input,
        started: Promise.withResolvers<void>(),
        opened: false,
        over: false,
        full: false,
        chats: new Map(),
        waiting: { messages: 0, characters: 0 },
        closing: null,
        gone: new AbortController()
      }
      connections.set(live.id, live)
      try {
        const { app, account, login } = input
        const answer = await request(
          'connect',
          { connection: live.id, app, account, login },
          CHAT_CONNECT_TIMEOUT_MS,
          input.signal
        )
        const connected = chatConnectedSchema.safeParse(answer)
        if (!connected.success) {
          const issue = connected.error.issues[0]
          throw new Error(`connect() returned a wrong ${issue?.path.join('.')}: ${issue?.message}`)
        }
        if (live.over) {
          throw new Error('the plugin stopped')
        }
        live.opened = true
        return {
          ...connected.data,
          start: () => live.started.resolve(),
          send: (post) => send(live, post),
          close: () => close(live)
        }
      } catch (error) {
        await close(live)
        throw requestError(normalizePluginErrorCode(errorCode(error)), withoutSecrets(input, error))
      }
    },

    /** Answers a call of the plugin's `Chat`, or null for any other host call. */
    handleCall(method: string, params: unknown): Promise<PluginHostCallOutcome> | null {
      if (method === CHAT_HOST_METHODS.received) {
        const call = read(method, chatReceivedParamsSchema, params)
        return 'refusal' in call
          ? Promise.resolve(call.refusal)
          : received(call.live, call.params.message)
      }
      if (method === CHAT_HOST_METHODS.status) {
        const call = read(method, chatStatusParamsSchema, params)
        if ('refusal' in call) {
          return Promise.resolve(call.refusal)
        }
        const { input } = call.live
        const { state, text } = call.params.report
        input.listener.status(
          text === undefined ? { state } : { state, text: withoutSecrets(input, text) }
        )
        return Promise.resolve({ ok: true, value: null })
      }
      return null
    },

    /** The worker is closing or gone. */
    endAll(reason: string): void {
      for (const live of connections.values()) {
        end(live, reason)
      }
    }
  }
}

const CLOSED = refused('cancelled', 'the connection is closed')

function refused(code: PluginErrorCode, error: string): PluginHostCallOutcome {
  return { ok: false, code, error }
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

/** Chat libraries like to put the address they called, with the token in it, into their errors. */
function withoutSecrets(
  { login, secretKeys }: Pick<PluginChatConnectInput, 'login' | 'secretKeys'>,
  error: unknown
): string {
  return secretKeys.reduce((text, key) => {
    const secret = login[key]
    return secret ? text.replaceAll(secret, '[hidden]') : text
  }, errorMessage(error))
}
