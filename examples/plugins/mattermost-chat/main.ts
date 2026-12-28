import type { Chat, Outgoing, Person, Result, Sent } from 'orca/chat'
import type { OrcaWorkerApi } from 'orca/worker'
import { ApiError, MattermostApi, neverSent } from './mattermost-api'
import type { Channel, Post, User } from './mattermost-api'

/** Fixed in the server, which does not tell it. */
const MOST_CHARACTERS = 16_383

export default function activate(orca: OrcaWorkerApi) {
  orca.chat.register('mattermost', {
    async connect({ account, login, chat, signal }) {
      const api = new MattermostApi(login.server!, login.token!)
      const me = await api.call<User>('/users/me', { signal }).catch(async (error: unknown) => {
        if (error instanceof ApiError && error.status === 401) {
          await signedOut(chat)
        }
        throw readable(error)
      })
      const config = await api.call<Record<string, string>>('/config/client?format=old', { signal })
      const reader = new Reader(api, me, chat, orca.storage, `${account}/seen`)
      // Listening first, so that nothing falls between the missed posts and the new ones.
      const socket = await api.listen(signal, {
        posted: (post) => reader.posted(post),
        lost: () => void chat.status({ state: 'disconnected' })
      })
      void reader.start().catch((error: unknown) => {
        console.error('could not read the missed posts', error)
        void chat.status({ state: 'disconnected', text: 'Could not read the missed messages.' })
      })
      return {
        me: { id: me.id, name: nameOf(me) },
        server: config.SiteURL || api.origin,
        limits: { text: { max: MOST_CHARACTERS } },
        async send(post, sending) {
          const result = await send(api, me, post, sending)
          if (result === 'signed-out') {
            await signedOut(chat)
            return { kind: 'later' }
          }
          return result
        },
        async close() {
          reader.close()
          socket.close()
        }
      }
    }
  })
}

const nameOf = (user: User): string =>
  user.nickname || [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username

const signedOut = (chat: Chat): Promise<void> =>
  chat.status({ state: 'signed-out', text: 'Mattermost does not know this token.' })

/** The words of the owner's error line. */
function readable(error: unknown): unknown {
  if (neverSent(error)) {
    return new Error('there is no server at this address.')
  }
  return error instanceof ApiError || !(error instanceof TypeError)
    ? error
    : new Error('the server did not answer.')
}

/** "@maya" or "@all" in an answer must reach nobody's phone; in code it does not anyway. */
function withoutPings(text: string): string {
  return text
    .split(/(```[^]*?```|`[^`\n]*`)/)
    .map((part, index) => (index % 2 ? part : part.replace(/(?<!\w)@(?=\w)/g, '@\u200b')))
    .join('')
}

async function send(
  api: MattermostApi,
  me: User,
  post: Outgoing,
  signal: AbortSignal
): Promise<Result<Sent> | 'signed-out'> {
  try {
    const sent = await api.call<Post>('/posts', {
      signal,
      body: {
        channel_id: post.chat,
        root_id: post.thread ?? post.replyTo ?? '',
        message: withoutPings(post.text),
        // For a short while Mattermost gives back the first post instead of making a second one.
        pending_post_id: `${me.id}:${post.id}`
      }
    })
    return { kind: 'done', id: sent.id, thread: sent.root_id || undefined, sentAt: sent.create_at }
  } catch (error) {
    if (neverSent(error)) {
      return { kind: 'later' }
    }
    if (!(error instanceof ApiError) || error.status >= 500) {
      return { kind: 'unknown' }
    }
    if (error.status === 401) {
      return 'signed-out'
    }
    if (error.status === 429) {
      return { kind: 'later', afterMs: error.retryAfterMs }
    }
    const why = /message_length/.test(error.id) ? 'too-long' : 'refused'
    return { kind: 'never', why, text: error.message }
  }
}

/** Passes on what people write: first what came while nobody listened, then the new posts. */
class Reader {
  private readonly users = new Map<string, Promise<User>>()
  private readonly channels = new Map<string, Promise<Channel>>()
  private readonly waiting: Post[] = []
  private seen: { since: number; channels: Record<string, number> } = { since: 0, channels: {} }
  /** One after the other, as looking up a name takes a while. */
  private line: Promise<void> | null = null
  private saving: Promise<void> = Promise.resolve()
  private isClosed = false

  constructor(
    private readonly api: MattermostApi,
    private readonly me: User,
    private readonly chat: Chat,
    private readonly storage: OrcaWorkerApi['storage'],
    private readonly key: string
  ) {}

  close(): void {
    this.isClosed = true
  }

  posted(post: Post): void {
    if (this.line) {
      this.line = this.line.then(() => this.pass(post)).catch((error: unknown) => this.fail(error))
    } else {
      this.waiting.push(post)
    }
  }

  async start(): Promise<void> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `save` writes this key.
    const saved = (await this.storage.get(this.key)) as typeof this.seen | null
    if (saved) {
      this.seen = saved
      for (const post of await this.missed()) {
        await this.pass(post)
      }
    } else {
      this.seen.since = Date.now()
      await this.save()
    }
    this.line = Promise.resolve()
    this.waiting.splice(0).forEach((post) => this.posted(post))
  }

  private async missed(): Promise<Post[]> {
    const channels = await this.api.call<Channel[]>(`/users/${this.me.id}/channels`)
    const found: Post[] = []
    for (const channel of channels) {
      const last = this.seen.channels[channel.id] ?? this.seen.since
      if (channel.last_post_at > last) {
        // `since` also brings old posts that were edited, and at most 1,000 of all.
        const { posts } = await this.api.call<{ posts: Record<string, Post> }>(
          `/channels/${channel.id}/posts?since=${last}`
        )
        found.push(...Object.values(posts).filter((post) => post.create_at > last))
      }
    }
    return found.sort((a, b) => a.create_at - b.create_at)
  }

  private async pass(post: Post): Promise<void> {
    const { props } = post
    // Somebody else's program writes under the name of a person: never take that for the person.
    const isProgram = ['from_webhook', 'from_plugin', 'from_oauth_app'].some((key) => props?.[key])
    if (this.isClosed || post.user_id === this.me.id || post.type || post.delete_at || isProgram) {
      return
    }
    const [channel, author] = await Promise.all([
      this.channel(post.channel_id),
      this.user(post.user_id)
    ])
    const names = [...post.message.matchAll(/(?<![\w@])@([a-z0-9][a-z0-9._-]*)/gi)]
      .map(([, name]) => name!.toLowerCase().replace(/[._-]+$/, ''))
      .filter((name) => !['all', 'channel', 'here'].includes(name))
    const isForMe = names.includes(this.me.username)
    const root = post.root_id ? await this.root(post.root_id) : undefined
    const isDirect = channel.type === 'D'
    this.chat
      .received({
        id: post.id,
        chat: {
          id: channel.id,
          kind: isDirect ? 'direct' : 'group',
          name: isDirect ? undefined : channel.display_name
        },
        thread: post.root_id || undefined,
        sender: this.person(author),
        sentAt: post.create_at,
        text: this.withoutMention(post.message),
        addressed: isForMe ? 'me' : names.length > 0 ? 'others' : 'nobody',
        replyTo: root
      })
      .then(() => {
        this.seen.channels[channel.id] = post.create_at
        return this.save()
      })
      .catch(() => {})
  }

  /** What the thread is about. */
  private async root(id: string) {
    try {
      const post = await this.api.call<Post>(`/posts/${id}`)
      return { id, text: post.message, sender: this.person(await this.user(post.user_id)) }
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) {
        return { id }
      }
      throw error
    }
  }

  private withoutMention(text: string): string {
    return text.replace(new RegExp(`(?<![\\w@])@${this.me.username}(?![\\w-])`, 'gi'), '').trim()
  }

  private person(user: User): Person {
    return { id: user.id, name: nameOf(user), bot: user.is_bot || undefined }
  }

  private user(id: string): Promise<User> {
    return cached(this.users, id, () => this.api.call<User>(`/users/${id}`))
  }

  private channel(id: string): Promise<Channel> {
    return cached(this.channels, id, () => this.api.call<Channel>(`/channels/${id}`))
  }

  private save(): Promise<void> {
    this.saving = this.saving.catch(() => {}).then(() => this.storage.set(this.key, this.seen))
    return this.saving
  }

  private fail(error: unknown): void {
    if (!this.isClosed) {
      console.error('could not read a post', error)
      void this.chat.status({ state: 'disconnected' })
    }
  }
}

function cached<T>(known: Map<string, Promise<T>>, id: string, load: () => Promise<T>): Promise<T> {
  const found = known.get(id) ?? load()
  known.set(id, found)
  found.catch(() => known.delete(id))
  return found
}
