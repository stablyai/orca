import { randomUUID } from 'node:crypto'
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
  CHAT_DOWNLOAD_TIMEOUT_MS,
  CHAT_UPLOAD_TIMEOUT_MS,
  CHAT_CLOSE_TIMEOUT_MS,
  CHAT_CONNECT_TIMEOUT_MS,
  CHAT_HOST_METHODS,
  CHAT_WORKER_METHODS,
  chatChangedParamsSchema,
  chatPressedParamsSchema,
  chatReceivedParamsSchema,
  chatRefusedParamsSchema,
  chatStatusParamsSchema,
  readChatConnected,
  readChatSendResult,
  type ChatChange,
  type ChatConnected,
  type ChatDone,
  type ChatIncoming,
  type ChatLogin,
  type ChatMessageAt,
  type ChatOptionalCall,
  type ChatOutgoing,
  type ChatPlaceChange,
  type ChatPress,
  type ChatPressed,
  type ChatRefusal,
  type ChatSeen,
  type ChatSendResult,
  type ChatStatus
} from '#shared/plugins/workers/plugin-chat-protocol'
import { createOwnerText } from './plugin-chat-owner-text'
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
  /** One after the other, before what comes later. Rejecting ends the connection. */
  moved(from: string, to: string): Promise<void>
  /** The app calls this chat a group, or `hasGrown`: it says that somebody joined it. Told at once,
   *  whatever still waits, and settles once that is saved. */
  grew(chat: ChatIncoming['chat'], hasGrown: boolean): Promise<void>
  /** Beside the messages: the chat app waits only seconds for the answer. */
  pressed(press: ChatPress): Promise<ChatPressed>
  /** Orca could not read a message, so it is lost. The connection stays: closing it would only bring
   *  the same message back. */
  refused(refusal: ChatRefusal): void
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
  seen?: ChatSeen
  /** Keys of `login` whose values are kept out of every text and the log. */
  secretKeys: readonly string[]
  /** Gives up connecting; an open connection is ended by `close`. */
  signal?: AbortSignal
  listener: PluginChatListener
}

export type PluginChatConnection = ChatConnected & {
  /** Lets `received` begin, once it is clear that this is the right bot. */
  start(): void
  /** Never rejects. `moved`: Orca knows the new id already. `later` without a wait: the connection was gone before anything was sent.
   *  Does not keep an order: whoever sends waits for each part of a chat before the next. */
  send(post: ChatOutgoing): Promise<ChatSendResult>
  /** Only what `can` names; none rejects, and none is tried again. */
  edit(at: ChatMessageAt, change: ChatChange): Promise<ChatDone>
  remove(at: ChatMessageAt): Promise<ChatDone>
  busy(at: ChatMessageAt, on: boolean): Promise<ChatDone>
  /** Writes the file to `path`. */
  download(
    file: { id: string; at: ChatMessageAt; path: string; maxBytes: number },
    signal: AbortSignal
  ): Promise<ChatDone>
  /** What was said before a message, in its thread if it has one; `messages` in the result. */
  history(
    asked: { chat: string; thread?: string; before?: string; limit: number },
    signal: AbortSignal
  ): Promise<ChatDone>
  /** `chat` in the result: the chat of two with somebody, also when it was there already. */
  openDirect(asked: { person: string }, signal: AbortSignal): Promise<ChatDone>
  /** `people` and `chats` in the result, the best ones first. */
  find(asked: { text: string; want: 'people' | 'groups' }, signal: AbortSignal): Promise<ChatDone>
  /** `member` in the result: whether the person is in the group now. */
  isMember(asked: { person: string; chat: string }, signal: AbortSignal): Promise<ChatDone>
  /** Fires once the plugin has closed it or its process has ended. */
  gone: AbortSignal
  /** Resolves once nothing of the connection is left: the plugin closed it or its process has
   *  ended, and `received` is done here. */
  close(): Promise<void>
}

type Live = {
  id: string
  input: PluginChatConnectInput
  /** Makes a text of the plugin fit to be logged, shown or passed on. */
  ownerText: (text: string) => string
  /** Messages wait for it, from the first moment of `connect` on. */
  started: PromiseWithResolvers<void>
  opened: boolean
  over: boolean
  full: boolean
  chats: Map<string, Promise<void>>
  /** What it called a group, and whether that grew from a chat of two. */
  groups: Map<string, boolean>
  /** What comes with a new id of a chat waits until Orca knows that id. Never rejects. */
  moves: Promise<unknown>
  waiting: { messages: number; characters: number }
  closing: Promise<void> | null
  /** Fires once it is closed: a post still without an answer will not get one. */
  gone: AbortController
}

const lengthOf = ({ replyTo, threadStart, forwarded = [], ...message }: ChatIncoming): number =>
  [message, replyTo, threadStart, ...forwarded].reduce(
    (sum, part) => sum + (part?.text?.length ?? 0) + JSON.stringify(part?.files ?? '').length,
    0
  )

/** Orca's half of `orca.chat` for one worker process. */
export function createPluginWorkerChatConnections(
  channel: PluginWorkerRequestChannel,
  /** `gone` settles once the process has ended. The supervisor starts a killed one again. */
  worker: { kill: () => void; gone: Promise<void> },
  log: PluginWorkerLogSink
) {
  const request: Request = (name, params, timeoutMs, signal) =>
    sendPluginWorkerRequest(channel, CHAT_WORKER_METHODS[name], params, timeoutMs, name, signal)
  const connections = new Map<string, Live>()
  const posts = createPostGate()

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
        // Only a proper close proves that it is gone; else it could stay connected beside the next
        // one, until the process has ended.
        if (channel.isRunning()) {
          log(
            'error',
            `${live.input.app}: ending the plugin: ${live.ownerText(errorMessage(error))}`
          )
          worker.kill()
        }
        await worker.gone
      }
      live.gone.abort()
      await Promise.all([live.moves, ...live.chats.values()])
      connections.delete(live.id)
    })()
    return live.closing
  }

  const { send, call } = createPostCalls({ request, posts, log, end })
  const { chatChanged, pressed } = createEventCalls(end)

  async function received(live: Live, message: ChatIncoming): Promise<PluginHostCallOutcome> {
    const { waiting, chats, moves } = live
    // Also of a message that finds no room: what waits already must not go to a group.
    if (message.chat.kind === 'group') {
      void growsNow(live, message.chat)
    }
    if (live.full) {
      return CLOSED
    }
    const characters = lengthOf(message)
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
        await Promise.all([live.started.promise, moves])
        if (live.over) {
          return false
        }
        try {
          if (message.chat.kind === 'direct' && live.groups.has(message.chat.id)) {
            // Somebody joined after it was written.
            await growsNow(live, { ...message.chat, kind: 'group' }, true)
          }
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
  function read<T extends { connection: string }>(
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
      const { app, account, login, seen, secretKeys, signal } = input
      if (signal?.aborted) {
        // Before anything is sent: there is nothing to close, and nobody else to disturb.
        throw requestError('cancelled', 'connect was cancelled')
      }
      const live: Live = {
        id: randomUUID(),
        input,
        ownerText: createOwnerText(secretKeys.map((key) => login[key] ?? '')),
        started: Promise.withResolvers<void>(),
        opened: false,
        over: false,
        full: false,
        chats: new Map(),
        groups: new Map(),
        moves: Promise.resolve(),
        waiting: { messages: 0, characters: 0 },
        closing: null,
        gone: new AbortController()
      }
      connections.set(live.id, live)
      try {
        const answer = await request(
          'connect',
          { connection: live.id, app, account, login, seen },
          CHAT_CONNECT_TIMEOUT_MS,
          signal
        )
        const connected = readChatConnected(answer)
        if (live.over) {
          throw new Error('the plugin stopped')
        }
        live.opened = true
        return {
          ...connected,
          start: () => {
            // Again, and before anything else: a first login had no account until now.
            live.groups.forEach((hasGrown, id) => {
              void growsNow(live, { id, kind: 'group' }, hasGrown)
            })
            live.started.resolve()
          },
          send: (post) => send(live, post),
          edit: (at, change) => call(live, 'edit', at.chat, [at, change]),
          remove: (at) => call(live, 'remove', at.chat, [at]),
          busy: (at, on) => call(live, 'busy', at.chat, [at, on]),
          download: (file, signal) => call(live, 'download', file.at.chat, [file], signal),
          history: (asked, signal) => call(live, 'history', asked.chat, [asked], signal),
          openDirect: async (asked, signal) => {
            const said = await call(live, 'openDirect', null, [asked], signal)
            return said.kind === 'done' && live.groups.has(said.chat ?? '')
              ? { kind: 'never', why: 'refused', text: 'Others can read in that chat.' }
              : said
          },
          find: (asked, signal) => call(live, 'find', null, [asked], signal),
          isMember: (asked, signal) => call(live, 'isMember', asked.chat, [asked], signal),
          gone: live.gone.signal,
          close: () => close(live)
        }
      } catch (error) {
        await close(live)
        const text = live.ownerText(errorMessage(error))
        throw requestError(normalizePluginErrorCode(errorCode(error)), text)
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
      if (method === CHAT_HOST_METHODS.pressed) {
        const call = read(method, chatPressedParamsSchema, params)
        return 'refusal' in call
          ? Promise.resolve(call.refusal)
          : pressed(call.live, call.params.press)
      }
      if (method === CHAT_HOST_METHODS.chatChanged) {
        const call = read(method, chatChangedParamsSchema, params)
        return 'refusal' in call
          ? Promise.resolve(call.refusal)
          : chatChanged(call.live, call.params.change)
      }
      if (method === CHAT_HOST_METHODS.refused) {
        const call = read(method, chatRefusedParamsSchema, params)
        if (!('refusal' in call)) {
          tellRefusal(call.live, call.params.refusal, log)
        }
        return Promise.resolve(CLOSED)
      }
      if (method === CHAT_HOST_METHODS.status) {
        const call = read(method, chatStatusParamsSchema, params)
        if ('refusal' in call) {
          return Promise.resolve(call.refusal)
        }
        const { state, text } = call.params.report
        call.live.input.listener.status(
          text === undefined ? { state } : { state, text: call.live.ownerText(text) }
        )
        return Promise.resolve({ ok: true, value: null })
      }
      return null
    },

    holdPosts: posts.hold,

    /** The worker is closing or gone. */
    endAll(reason: string): void {
      for (const live of connections.values()) {
        end(live, reason)
      }
    }
  }
}

/** False when it could not be saved: then nothing more may come in or go out. */
function takeMove(
  live: Live,
  tell: () => Promise<void>,
  end: (live: Live, reason: string) => void
): Promise<boolean> {
  const known = live.moves.then(async () => {
    await live.started.promise
    if (live.over) {
      return false
    }
    try {
      await tell()
      return true
    } catch (error) {
      end(live, `what changed about a chat could not be saved: ${errorMessage(error)}`)
      return false
    }
  })
  live.moves = known
  return known
}

/** Not awaited where the message itself is taken later: that saves it again, or fails. */
function growsNow(live: Live, chat: ChatIncoming['chat'], hasGrown = false): Promise<void> {
  live.groups.set(chat.id, hasGrown || live.groups.get(chat.id) === true)
  const saved = live.input.listener.grew(chat, hasGrown)
  saved.catch(() => undefined)
  return saved
}

/** Each other way in which the app says that a chat is a group, before anything is made of it. */
function hearGroups(live: Live, chats: (Pick<ChatIncoming['chat'], 'id' | 'kind'> | string)[]) {
  for (const chat of chats) {
    const { id, kind } = typeof chat === 'string' ? { id: chat, kind: 'group' as const } : chat
    if (kind === 'group') {
      void growsNow(live, { id, kind })
    }
  }
}

/** A message is lost, but not the word that its chat is a group. */
function tellRefusal(live: Live, refusal: ChatRefusal, log: PluginWorkerLogSink): void {
  const { chat, isGroup, detail } = refusal
  log('warn', `a message was not taken: ${detail}`)
  hearGroups(live, chat && isGroup ? [chat] : [])
  void live.started.promise.then(() => live.over || live.input.listener.refused(refusal))
}

/** What people do beside writing. */
function createEventCalls(end: (live: Live, reason: string) => void) {
  async function chatChanged(live: Live, change: ChatPlaceChange): Promise<PluginHostCallOutcome> {
    const { listener } = live.input
    let tell: (() => Promise<void>) | undefined
    if (change.what === 'moved') {
      hearGroups(live, [change.from, change.chat])
      tell = () => listener.moved(change.from, change.chat.id)
    } else if (change.what === 'grown') {
      void growsNow(live, change.chat, true)
      tell = () => growsNow(live, change.chat, true)
    } else {
      hearGroups(live, [change.chat])
    }
    return !tell || (await takeMove(live, tell, end)) ? { ok: true, value: null } : CLOSED
  }

  async function pressed(live: Live, press: ChatPress): Promise<PluginHostCallOutcome> {
    await live.started.promise
    if (live.over) {
      return CLOSED
    }
    try {
      return { ok: true, value: await live.input.listener.pressed(press) }
    } catch (error) {
      return refused('action_failed', errorMessage(error))
    }
  }

  return { chatChanged, pressed }
}

/** Knows the posts under way. While it is held, none may start. */
function createPostGate() {
  const underWay = new Set<Promise<unknown>>()
  let holds = 0
  return {
    held: (): boolean => holds > 0,
    async track<T>(post: Promise<T>): Promise<T> {
      underWay.add(post)
      try {
        return await post
      } finally {
        underWay.delete(post)
      }
    },
    async hold(): Promise<() => void> {
      holds += 1
      await Promise.allSettled(underWay)
      return () => {
        holds -= 1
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

type Request = (
  name: keyof typeof CHAT_WORKER_METHODS,
  params: unknown,
  timeoutMs: number,
  signal?: AbortSignal
) => Promise<unknown>

function createPostCalls(deps: {
  request: Request
  posts: ReturnType<typeof createPostGate>
  log: PluginWorkerLogSink
  end: (live: Live, reason: string) => void
}) {
  const { request, posts, log, end } = deps

  async function send(live: Live, post: ChatOutgoing): Promise<ChatSendResult> {
    if (live.over || posts.held()) {
      return { kind: 'later', ...(live.over ? {} : { afterMs: 0 }) }
    }
    const timeoutMs = post.files ? CHAT_UPLOAD_TIMEOUT_MS : CHAT_CALL_TIMEOUT_MS
    try {
      const said = request('send', { connection: live.id, post }, timeoutMs, live.gone.signal)
      // No update waits for a big file, and all answers with it: the assistant hears that it ended.
      const result = readChatSendResult(await (post.files ? said : posts.track(said)))
      if (result.kind === 'moved') {
        const { to } = result
        hearGroups(live, [post.chat, to])
        await takeMove(live, () => live.input.listener.moved(post.chat, to), end)
      }
      return result.kind === 'never' && result.text !== undefined
        ? { ...result, text: live.ownerText(result.text) }
        : result
    } catch (error) {
      log('warn', `${live.input.app}: send failed: ${live.ownerText(errorMessage(error))}`)
      // A "working" post or a big file must not cut off an answer under way.
      if (errorCode(error) === 'timeout' && !post.working && !post.files) {
        // Its process may be stuck, and then every other post would be lost the same way. Closing
        // shows it, and ends the process if need be.
        end(live, 'a post got no answer')
      }
      return { kind: 'unknown' }
    }
  }

  async function call(
    live: Live,
    name: ChatOptionalCall,
    /** Null for one that is not about a chat, so nothing can have moved. */
    chat: string | null,
    args: unknown[],
    /** Ends it before its own time limit. */
    given?: AbortSignal
  ): Promise<ChatDone> {
    // The others change nothing in the chat, so no update waits for them.
    const isPost = !given
    if (live.over || (isPost && posts.held())) {
      return { kind: 'later' }
    }
    const params = { connection: live.id, args }
    const timeoutMs = given ? CHAT_DOWNLOAD_TIMEOUT_MS : CHAT_CALL_TIMEOUT_MS
    const signal = given ? AbortSignal.any([live.gone.signal, given]) : live.gone.signal
    try {
      const said = request(name, params, timeoutMs, signal)
      const result = readChatSendResult(await (isPost ? posts.track(said) : said))
      if (result.kind === 'never' && result.text !== undefined) {
        return { ...result, text: live.ownerText(result.text) }
      }
      if (result.kind !== 'moved') {
        const { chats = [], messages = [] } = result.kind === 'done' ? result : {}
        hearGroups(live, [...chats, ...messages.map((message) => message.chat)])
        return result
      }
      if (chat === null) {
        return { kind: 'unknown' }
      }
      const { to } = result
      hearGroups(live, [chat, to])
      await takeMove(live, () => live.input.listener.moved(chat, to), end)
      // What is in the old chat is out of reach.
      return { kind: 'never', why: 'gone' }
    } catch (error) {
      log('warn', `${live.input.app}: ${name} failed: ${live.ownerText(errorMessage(error))}`)
      return { kind: 'unknown' }
    }
  }

  return { send, call }
}
