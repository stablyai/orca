import type { Button, Chat, ChatResult, Incoming, Outgoing, Person, Sent } from 'orca/chat'
import type { OrcaWorkerApi } from 'orca/worker'
import { ApiError, neverSent, SlackApi } from './slack-api'
import type { Block, Channel, Message, Pressed, User } from './slack-api'

/** Of all Markdown in one post. */
const MOST_CHARACTERS = 12_000
const MOST_BUTTONS = 25
const MOST_IN_BUTTON = 75
const TOKEN_IS_WRONG = [
  'invalid_auth',
  'not_authed',
  'account_inactive',
  'token_revoked',
  'token_expired'
]

export default function activate(orca: OrcaWorkerApi) {
  orca.chat.register('slack', {
    async connect({ login, chat, signal }) {
      const api = new SlackApi(login.bot!)
      try {
        const me = await api.call<{ user_id: string; user: string; url: string }>(
          'auth.test',
          {},
          signal
        )
        const reader = new Reader(api, me.user_id, chat)
        const line = await new SlackApi(login.app!).listen(
          {
            message: (message) => reader.said(message),
            pressed: (press) => reader.pressed(press),
            lost: (reason) =>
              void (reason && isSignedOut(reason)
                ? signedOut(chat)
                : chat.status({ state: 'disconnected' }))
          },
          signal
        )
        return {
          me: { id: me.user_id, name: me.user },
          server: me.url,
          limits: {
            text: { max: MOST_CHARACTERS, rich: ['tables', 'headings'] },
            buttons: { max: MOST_BUTTONS }
          },
          send: (post, sending) => answer(chat, () => send(api, post, sending)),
          edit: (at, { text, buttons }, editing) =>
            answer(chat, () =>
              api.call(
                'chat.update',
                { channel: at.chat, ts: at.message, ...words(text, buttons) },
                editing
              )
            ),
          remove: (at, removing) =>
            answer(chat, () =>
              api.call('chat.delete', { channel: at.chat, ts: at.message }, removing)
            ),
          async close() {
            line.close()
          }
        }
      } catch (error) {
        if (error instanceof ApiError && isSignedOut(error.code)) {
          await signedOut(chat)
        }
        throw error
      }
    }
  })
}

const isSignedOut = (code: string): boolean => TOKEN_IS_WRONG.includes(code)
const signedOut = (chat: Chat): Promise<void> =>
  chat.status({ state: 'signed-out', text: 'Slack does not know one of the tokens.' })

const row = (buttons: Button[] = []): Block[] =>
  buttons.length === 0
    ? []
    : [
        {
          type: 'actions',
          elements: buttons.map(({ id, label, style }) => ({
            type: 'button',
            action_id: id,
            text: { type: 'plain_text', text: label.slice(0, MOST_IN_BUTTON) },
            ...(style ? { style: style === 'good' ? 'primary' : 'danger' } : {})
          }))
        }
      ]

/** `text` is what a notification shows. */
const words = (text: string, buttons?: Button[]) => ({
  text,
  blocks: [{ type: 'markdown', text }, ...row(buttons)]
})

async function send(api: SlackApi, post: Outgoing, signal: AbortSignal): Promise<Sent> {
  const thread = post.thread ?? post.replyTo
  const { ts } = await api.call<{ ts: string }>(
    'chat.postMessage',
    {
      channel: post.chat,
      thread_ts: thread,
      unfurl_links: false,
      unfurl_media: false,
      ...words(post.text, post.buttons)
    },
    signal
  )
  return { id: ts, thread, sentAt: timeOf(ts) }
}

/** What became of a call, in the words of Orca. */
async function answer<T>(chat: Chat, call: () => Promise<T>): Promise<ChatResult<T>> {
  try {
    return { ...(await call()), kind: 'done' }
  } catch (error) {
    if (neverSent(error)) {
      return { kind: 'later' }
    }
    if (!(error instanceof ApiError)) {
      return { kind: 'unknown' }
    }
    if (error.status === 429) {
      return { kind: 'later', afterMs: error.retryAfterMs }
    }
    if (error.status >= 500 || ['internal_error', 'fatal_error'].includes(error.code)) {
      return { kind: 'unknown' }
    }
    if (isSignedOut(error.code)) {
      await signedOut(chat)
      return { kind: 'later' }
    }
    const isGone = ['message_not_found', 'thread_not_found'].includes(error.code)
    const isLong = ['msg_too_long', 'msg_blocks_too_long'].includes(error.code)
    const why = isGone ? 'gone' : isLong ? 'too-long' : 'refused'
    return { kind: 'never', why, text: error.message }
  }
}

const timeOf = (ts: string): number => Math.round(Number(ts) * 1000)
const nameOf = ({ name, profile }: User): string =>
  profile?.display_name || profile?.real_name || name

const MARKED = /<(?:@([A-Z0-9]+)(?:\|[^>]*)?|#[A-Z0-9]+\|([^>]*)|([^>|]+)(?:\|([^>]*))?)>/g
const mentionsIn = (text: string): string[] =>
  [...text.matchAll(MARKED)].flatMap(([, person]) => person ?? [])

/** Passes on what people write and press. */
class Reader {
  private readonly users = new Map<string, Promise<User>>()
  private readonly channels = new Map<string, Promise<Channel>>()

  constructor(
    private readonly api: SlackApi,
    private readonly me: string,
    private readonly chat: Chat
  ) {}

  said(message: Message): Promise<void> {
    const { user, bot_id: bot, subtype } = message
    const isOwnWords = [undefined, 'file_share', 'thread_broadcast'].includes(subtype)
    if (!user || bot || user === this.me || !isOwnWords) {
      return Promise.resolve()
    }
    return this.chat.received(this.read(message, user))
  }

  async pressed({ user, container, message, actions: [action] }: Pressed): Promise<void> {
    const { channel_id: channel, message_ts: ts, thread_ts: thread } = container
    const said = await this.chat.pressed?.({
      id: action!.action_ts,
      at: { chat: channel, thread, message: ts },
      button: action!.action_id,
      sender: await this.person(user.id)
    })
    const { note, post } = said ?? {}
    // After the answer to Slack, which is all that has to be there within 3 seconds.
    void Promise.allSettled([
      note &&
        this.api.call('chat.postEphemeral', {
          channel,
          user: user.id,
          thread_ts: thread,
          text: note
        }),
      post &&
        this.api.call('chat.update', {
          channel,
          ts,
          ...(post.text === undefined
            ? {
                text: message?.text,
                blocks: [
                  ...(message?.blocks ?? []).filter(({ type }) => type !== 'actions'),
                  ...row(post.buttons)
                ]
              }
            : words(post.text, post.buttons))
        })
    ])
  }

  private async read(message: Message, user: string): Promise<Incoming> {
    const { ts, channel, thread_ts: thread, text = '', attachments = [] } = message
    const [room, sender, threadStart] = await Promise.all([
      cached(this.channels, channel, async () => {
        const found = await this.api.call<{ channel: Channel }>('conversations.info', { channel })
        return found.channel
      }),
      this.person(user),
      thread && thread !== ts ? this.start(channel, thread) : undefined
    ])
    const named = mentionsIn(text)
    return {
      id: ts,
      chat: { id: channel, kind: room.is_im ? 'direct' : 'group', name: room.name },
      thread,
      threadStart,
      sender,
      sentAt: timeOf(ts),
      text: await this.readable(text.replaceAll(new RegExp(`<@${this.me}(\\|[^>]*)?>`, 'g'), '')),
      forwarded: await Promise.all(
        attachments
          .filter(({ is_share: isShare }) => isShare)
          .map(async ({ author_id: id, author_name: name, text: passed = '' }) => ({
            sender: { id, name },
            text: await this.readable(passed)
          }))
      ),
      addressed: named.includes(this.me) ? 'me' : named.length > 0 ? 'others' : 'nobody'
    }
  }

  /** What the thread is about. */
  private async start(channel: string, ts: string) {
    try {
      const { messages } = await this.api.call<{ messages: Message[] }>('conversations.replies', {
        channel,
        ts,
        limit: 1
      })
      const [first] = messages
      return {
        id: ts,
        text: first && (await this.readable(first.text ?? '')),
        sender: first?.user ? await this.person(first.user) : undefined
      }
    } catch (error) {
      if (error instanceof ApiError && error.status < 429) {
        return { id: ts }
      }
      throw error
    }
  }

  /** Slack writes people, channels and links as `<…>`. */
  private async readable(text: string): Promise<string> {
    const people = await Promise.all(
      mentionsIn(text).map(async (id) => [id, (await this.person(id)).name] as const)
    )
    const names = new Map(people)
    return text
      .replace(MARKED, (_all, person, channel, link, label) =>
        person
          ? `@${names.get(person)}`
          : channel !== undefined
            ? `#${channel}`
            : label && label !== link
              ? `${label} (${link})`
              : link
      )
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&amp;', '&')
      .trim()
  }

  private async person(id: string): Promise<Person> {
    const user = await cached(this.users, id, async () => {
      const found = await this.api.call<{ user: User }>('users.info', { user: id })
      return found.user
    })
    return { id, name: nameOf(user), handle: `@${user.name}`, bot: user.is_bot || undefined }
  }
}

function cached<T>(known: Map<string, Promise<T>>, id: string, load: () => Promise<T>): Promise<T> {
  const found = known.get(id) ?? load()
  known.set(id, found)
  found.catch(() => known.delete(id))
  return found
}
