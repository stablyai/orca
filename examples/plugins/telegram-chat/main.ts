import { randomBytes } from 'node:crypto'
import type {
  Button,
  Chat,
  ChatResult,
  MessageAt,
  Outgoing,
  Person,
  Sent,
  SignInStep
} from 'orca/chat'
import type { OrcaWorkerApi } from 'orca/worker'
import { ApiError, neverSent, TelegramApi } from './telegram-api'
import type { Message, Update, User } from './telegram-api'
import { toHtml, toPlain } from './telegram-html'
import { nameOf, threadOf, toIncoming, toPerson, toPlace } from './telegram-messages'

const MOST_CHARACTERS = 4096
const MOST_FILE_BYTES = 50 * 1024 * 1024
/** Telegram's note after a press. */
const MOST_IN_NOTE = 200
/** The parts of an album come one by one. */
const ALBUM_MS = 600
/** A link to sign in with. */
const LINK_MS = 10 * 60_000
/** "typing" fades after 5 seconds. */
const TYPING_MS = 4_500
const PICTURE = /\.(?:png|jpe?g|webp)$/i

export default function activate(orca: OrcaWorkerApi) {
  orca.chat.register('telegram', {
    async signIn({ fields, before, show, ask, signal }) {
      const api = new TelegramApi(fields.token!)
      try {
        const me = await api.call<User>('getMe', {}, { signal })
        const { url } = await api.call<{ url: string }>('getWebhookInfo', {}, { signal })
        if (url) {
          await show({ text: 'Another program uses this bot. Take it over?' })
          await ask({})
          await api.call('deleteWebhook', {}, { signal })
        }
        // Orca knows the owner already, and may be reading the messages right now.
        return { login: fields, owner: before ? undefined : await whoOpens(api, me, show, signal) }
      } catch (error) {
        throw isSignedOut(error)
          ? new Error('Telegram does not know this token.')
          : isTaken(error)
            ? new Error('Another program reads the messages of this bot.')
            : error
      }
    },

    async connect({ login, chat, signal }) {
      const api = new TelegramApi(login.token!)
      const me = await api.call<User>('getMe', {}, { signal }).catch(async (error: unknown) => {
        if (isSignedOut(error)) {
          await signedOut(chat)
        }
        throw error
      })
      const { url } = await api.call<{ url: string }>('getWebhookInfo', {}, { signal })
      if (url) {
        throw new Error('Another program uses this bot. Take it off there first.')
      }
      const typing = new Map<string, ReturnType<typeof setInterval>>()
      const over = new AbortController()
      const reading = new Reader(api, me, chat, over.signal).read()
      const at = ({ chat, message }: MessageAt) => ({ chat_id: chat, message_id: Number(message) })
      return {
        me: { id: String(me.id), name: nameOf(me) },
        limits: {
          text: { max: MOST_CHARACTERS, mentions: true },
          buttons: { max: 20 },
          files: { maxBytes: MOST_FILE_BYTES },
          // Only to people who wrote to it once, so there is no `openDirect`; and it cannot search.
          writesFirst: true
        },
        send: (post, signal) => answer(chat, () => send(api, post, signal)),
        edit: (place, { text, buttons }, signal) =>
          answer(chat, () =>
            withHtml(toHtml(text), (words) =>
              api.call(
                'editMessageText',
                // Without the buttons Telegram would take them away.
                { ...at(place), ...words, ...QUIET_LINKS, reply_markup: keyboard(buttons) },
                { signal }
              )
            )
          ),
        remove: (place, signal) =>
          answer(chat, () => api.call('deleteMessage', at(place), { signal })),
        busy(place, on, signal) {
          const key = `${place.chat}/${place.message}`
          clearInterval(typing.get(key))
          typing.delete(key)
          const type = () =>
            api
              .call('sendChatAction', {
                chat_id: place.chat,
                message_thread_id: place.thread && Number(place.thread),
                action: 'typing'
              })
              .catch(() => undefined)
          if (on) {
            typing.set(key, setInterval(type, TYPING_MS))
            void type()
          }
          const reaction = on ? [{ type: 'emoji', emoji: '👀' }] : []
          return answer(chat, () =>
            api.call('setMessageReaction', { ...at(place), reaction }, { signal })
          )
        },
        async download(file, signal) {
          let isWhole = false
          const result = await answer(chat, async () => {
            isWhole = await api.download(file, signal)
          })
          return result.kind === 'done' && !isWhole ? { kind: 'never', why: 'too-long' } : result
        },
        isMember: ({ person, chat: room }, signal) =>
          answer(chat, async () => {
            // Telegram still names a group that the bot was taken out of.
            if (!(await isIn(api, room, String(me.id), signal))) {
              throw new ApiError('The bot is not in this group.', 403)
            }
            return { member: await isIn(api, room, person, signal) }
          }),
        async close() {
          over.abort()
          typing.forEach((timer) => clearInterval(timer))
          await reading
        }
      }
    }
  })
}

async function isIn(
  api: TelegramApi,
  room: string,
  person: string,
  signal: AbortSignal
): Promise<boolean> {
  type Member = { status: string; is_member?: boolean }
  try {
    const asked = { chat_id: room, user_id: Number(person) }
    const { status, is_member: isMember } = await api.call<Member>('getChatMember', asked, {
      signal
    })
    return status === 'restricted' ? isMember === true : !['left', 'kicked'].includes(status)
  } catch (error) {
    if (error instanceof ApiError && /(member|user) not found|PARTICIPANT/i.test(error.message)) {
      return false
    }
    throw error
  }
}

const QUIET_LINKS = { link_preview_options: { is_disabled: true } }

const isSignedOut = (error: unknown): boolean => error instanceof ApiError && error.code === 401
const isTaken = (error: unknown): boolean => error instanceof ApiError && error.code === 409
const signedOut = (chat: Chat): Promise<void> =>
  chat.status({ state: 'signed-out', text: 'Telegram does not know this token.' })

/** Whoever comes to the bot with the link that only this window shows. */
async function whoOpens(
  api: TelegramApi,
  me: User,
  show: (step: SignInStep) => Promise<void>,
  signal: AbortSignal
): Promise<Person> {
  let offset = 0
  for (;;) {
    const word = randomBytes(12).toString('hex')
    const link = `https://t.me/${me.username}?start=${word}`
    const until = Date.now() + LINK_MS
    await show({
      qr: link,
      link,
      text: 'Scan with your phone, or open Telegram. Then press Start.',
      until
    })
    while (Date.now() < until) {
      const updates = await api.call<Update[]>(
        'getUpdates',
        { offset, timeout: 25, allowed_updates: ['message'] },
        { signal }
      )
      for (const { update_id: id, message } of updates) {
        offset = id + 1
        if (
          message?.text !== `/start ${word}` ||
          message.chat.type !== 'private' ||
          !message.from
        ) {
          continue
        }
        // Else `connect` would get it once more.
        await api.call('getUpdates', { offset, timeout: 0 }, { signal })
        const text = 'You are connected. Write to me here.'
        await api.call('sendMessage', { chat_id: message.chat.id, text }, { signal })
        return toPerson(message.from)
      }
    }
  }
}

const keyboard = (buttons: Button[] = []) => ({
  inline_keyboard: buttons.map(({ id, label, style }) => [
    {
      text: label.slice(0, 64),
      callback_data: id,
      ...(style ? { style: style === 'good' ? 'success' : 'danger' } : {})
    }
  ])
})

/** As plain text if Telegram does not take the HTML. */
async function withHtml<T>(
  html: string,
  call: (words: { text: string; parse_mode?: 'HTML' }) => Promise<T>
): Promise<T> {
  try {
    return await call({ text: html, parse_mode: 'HTML' })
  } catch (error) {
    if (error instanceof ApiError && /can't parse entities/i.test(error.message)) {
      return call({ text: toPlain(html) })
    }
    throw error
  }
}

async function send(api: TelegramApi, post: Outgoing, signal: AbortSignal): Promise<Sent> {
  const place = {
    chat_id: post.chat,
    message_thread_id: post.thread && Number(post.thread),
    reply_parameters: post.replyTo && { message_id: Number(post.replyTo) },
    disable_notification: post.working,
    ...(post.buttons ? { reply_markup: keyboard(post.buttons) } : {})
  }
  const [file] = post.files ?? []
  const sent = file
    ? await sendFile(api, place, file, signal)
    : await withHtml(toHtml(post.text, post.tags), (words) =>
        api.call<Message>('sendMessage', { ...place, ...words, ...QUIET_LINKS }, { signal })
      )
  return { id: String(sent.message_id), thread: threadOf(sent), sentAt: sent.date * 1000 }
}

async function sendFile(
  api: TelegramApi,
  place: object,
  file: { name: string; path: string },
  signal: AbortSignal
): Promise<Message> {
  const post = (method: string, field: string) =>
    api.call<Message>(method, { ...place }, { signal, file: { ...file, field } })
  if (PICTURE.test(file.name)) {
    try {
      return await post('sendPhoto', 'photo')
    } catch (error) {
      // Such as one that is too large or too long for a picture.
      if (!(error instanceof ApiError) || ![400, 413].includes(error.code) || error.movedTo) {
        throw error
      }
    }
  }
  return post('sendDocument', 'document')
}

/** What became of a call, in the words of Orca. */
async function answer<T>(chat: Chat, call: () => Promise<T>): Promise<ChatResult<T>> {
  try {
    return { ...(await call()), kind: 'done' }
  } catch (error) {
    if (neverSent(error)) {
      return { kind: 'later' }
    }
    if (!(error instanceof ApiError) || error.code >= 500) {
      return { kind: 'unknown' }
    }
    if (error.movedTo) {
      return { kind: 'moved', to: String(error.movedTo) }
    }
    if (isSignedOut(error)) {
      await signedOut(chat)
      return { kind: 'later' }
    }
    if (error.code === 429) {
      return { kind: 'later', afterMs: error.retryAfterMs }
    }
    if (/message is not modified|message to delete not found/i.test(error.message)) {
      return { ...({} as T), kind: 'done' }
    }
    const isGone = /message to be replied not found|message thread not found/i.test(error.message)
    const isLong = /message is too long|file is too big|too large/i.test(error.message)
    return {
      kind: 'never',
      why: isGone ? 'gone' : isLong ? 'too-long' : 'refused',
      text: error.message
    }
  }
}

/** Passes on what people write and press, and tells Telegram which of it Orca has. */
class Reader {
  /** Not confirmed yet, so Telegram sends them again and again. */
  private readonly open = new Map<number, Promise<unknown>>()
  private readonly albums = new Map<string, { parts: Message[]; passed: Promise<void> }>()

  constructor(
    private readonly api: TelegramApi,
    private readonly me: User,
    private readonly chat: Chat,
    private readonly over: AbortSignal
  ) {}

  async read(): Promise<void> {
    let last = 0
    while (!this.over.aborted) {
      try {
        const updates = await this.api.call<Update[]>(
          'getUpdates',
          {
            // Confirms all before it, also after a crash: what Orca does not have comes again.
            offset: Math.min(...this.open.keys(), last + 1),
            timeout: this.open.size > 0 ? 0 : 25,
            allowed_updates: ['message', 'callback_query']
          },
          { signal: this.over }
        )
        const fresh = updates.filter(({ update_id: id }) => id > last)
        for (const update of fresh) {
          last = update.update_id
          const passed = this.pass(update)
          this.open.set(last, passed)
          // One that Orca did not take stays open: Orca connects again.
          const id = last
          passed.then(() => this.open.delete(id)).catch(() => {})
        }
        if (fresh.length === 0 && this.open.size > 0) {
          await new Promise((resolve) => setTimeout(resolve, 300))
        }
      } catch (error) {
        if (this.over.aborted) {
          return
        }
        const taken = isTaken(error)
        await (isSignedOut(error)
          ? signedOut(this.chat)
          : this.chat.status({
              state: taken ? 'blocked' : 'disconnected',
              text: taken ? 'Another program reads the messages of this bot.' : undefined
            }))
        return
      }
    }
  }

  private pass({ message, callback_query: press }: Update): Promise<unknown> {
    if (press) {
      return this.pressed(press)
    }
    if (!message) {
      return Promise.resolve()
    }
    const { chat, migrate_to_chat_id: to, migrate_from_chat_id: from } = message
    if (to || from) {
      const place = { id: String(to ?? chat.id), kind: 'group' as const, name: chat.title }
      const change = { what: 'moved' as const, from: String(from ?? chat.id), chat: place }
      return this.chat.chatChanged?.(change) ?? Promise.resolve()
    }
    if (message.text === '/start' && chat.type === 'private') {
      // Orca has no word for this, so the plugin greets by itself.
      const text = 'Hello! Write to me here.'
      return this.api.call('sendMessage', { chat_id: chat.id, text }).catch(() => undefined)
    }
    if (message.media_group_id) {
      return this.album(message, `${chat.id}/${message.media_group_id}`)
    }
    const read = toIncoming([message], this.me)
    return read ? this.chat.received(read) : Promise.resolve()
  }

  private album(message: Message, key: string): Promise<void> {
    const known = this.albums.get(key)
    if (known) {
      known.parts.push(message)
      return known.passed
    }
    const parts = [message]
    const whole = new Promise<void>((resolve) => setTimeout(resolve, ALBUM_MS)).then(() => {
      this.albums.delete(key)
      return toIncoming(parts, this.me)
    })
    // Holds back what was written after it, so the order stays.
    const passed = toIncoming(parts, this.me)
      ? this.chat.received(whole.then((read) => read!))
      : whole.then(() => undefined)
    this.albums.set(key, { parts, passed })
    return passed
  }

  /** Never fails, so that a press that came too late does not come again without end. */
  private async pressed({ id, from, message, data }: NonNullable<Update['callback_query']>) {
    if (!message || !data) {
      return
    }
    const at = {
      chat: toPlace(message.chat).id,
      thread: threadOf(message),
      message: String(message.message_id)
    }
    const said = await this.chat
      .pressed?.({ id, at, button: data, sender: toPerson(from) })
      .catch(() => ({ note: 'That did not work. Please try again.', post: undefined }))
    const text = said?.note?.slice(0, MOST_IN_NOTE)
    const place = { chat_id: message.chat.id, message_id: message.message_id }
    await Promise.allSettled([
      this.api.call('answerCallbackQuery', { callback_query_id: id, text }),
      said?.post &&
        (said.post.text === undefined
          ? this.api.call('editMessageReplyMarkup', {
              ...place,
              reply_markup: keyboard(said.post.buttons)
            })
          : withHtml(toHtml(said.post.text), (words) =>
              this.api.call('editMessageText', {
                ...place,
                ...words,
                ...QUIET_LINKS,
                reply_markup: keyboard(said.post!.buttons)
              })
            ))
    ])
  }
}
