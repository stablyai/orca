import type {
  Chat,
  Incoming,
  Outgoing,
  Person,
  Place,
  Quote,
  Result,
  Seen,
  Sent,
  Tag
} from 'orca/chat'
import type { OrcaWorkerApi } from 'orca/worker'
import { ApiError, MattermostApi, neverSent } from './mattermost-api'
import type { Channel, Post, User } from './mattermost-api'

/** Fixed in the server, which does not tell it. */
const MOST_CHARACTERS = 16_383
const MOST_FOUND = 50

export default function activate(orca: OrcaWorkerApi) {
  orca.chat.register('mattermost', {
    async connect({ login, seen, chat, signal }) {
      const api = new MattermostApi(login.server!, login.token!)
      const me = await api.call<User>('/users/me', { signal }).catch(async (error: unknown) => {
        if (error instanceof ApiError && error.status === 401) {
          await signedOut(chat)
        }
        throw error
      })
      const config = await api.call<Record<string, string>>('/config/client?format=old', { signal })
      const reader = new Reader(api, me, chat)
      // Listening first, so that nothing falls between the missed posts and the new ones.
      const socket = await api.listen(signal, {
        posted: (post) => reader.posted(post),
        lost: () => void chat.status({ state: 'disconnected' })
      })
      reader.start(await reader.missed(seen))
      return {
        me: { id: me.id, name: nameOf(me) },
        server: config.SiteURL || api.origin,
        limits: {
          text: { max: MOST_CHARACTERS, rich: ['tables', 'headings'], mentions: true },
          files: { maxBytes: Number(config.MaxFileSize) },
          writesFirst: true
        },
        send: (post, sending) =>
          answer(chat, async () =>
            send(api, me, { ...post, text: await reader.withTags(post) }, sending)
          ),
        edit: (at, change, signal) =>
          answer(chat, () =>
            api.call(`/posts/${at.message}/patch`, {
              method: 'PUT',
              body: { message: change.text },
              signal
            })
          ),
        remove: (at, signal) =>
          answer(chat, () => api.call(`/posts/${at.message}`, { method: 'DELETE', signal })),
        async download({ id, path, maxBytes }, signal) {
          let isWhole = false
          const result = await answer(chat, async () => {
            isWhole = await api.download({ id, path, maxBytes }, signal)
          })
          return result.kind === 'done' && !isWhole ? { kind: 'never', why: 'too-long' } : result
        },
        history: ({ limit, ...from }, signal) =>
          answer(chat, async () => ({ messages: await reader.before(from, limit, signal) })),
        busy: (at, on, signal) =>
          answer(chat, () =>
            on
              ? api.call('/reactions', {
                  body: { user_id: me.id, post_id: at.message, emoji_name: 'eyes' },
                  signal
                })
              : api.call(`/users/${me.id}/posts/${at.message}/reactions/eyes`, {
                  method: 'DELETE',
                  signal
                })
          ),
        openDirect: ({ person }, signal) =>
          answer(chat, async () => {
            const body = [me.id, person]
            return { chat: (await api.call<Channel>('/channels/direct', { body, signal })).id }
          }),
        find: (asked, signal) => answer(chat, () => reader.find(asked, signal)),
        isMember: ({ person, chat: channel }, signal) =>
          answer(chat, async () => {
            const members = await api.call<{ user_id: string }[]>(
              `/channels/${channel}/members/ids`,
              { body: [me.id, person], signal }
            )
            const isIn = (id: string) => members.some(({ user_id }) => user_id === id)
            // Everybody can look into an open channel, also a bot that is not in it.
            if (!isIn(me.id)) {
              throw new ApiError('The bot is not in this channel.', 403, '')
            }
            return { member: isIn(person) }
          }),
        async close() {
          socket.close()
        }
      }
    }
  })
}

const nameOf = (user: User): string =>
  user.nickname || [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username

const NAME = /(?<![\w@])@([a-z0-9][a-z0-9._-]*)/gi
/** Without the full stop of a sentence. */
const plainName = (name: string): string => name.toLowerCase().replace(/[._-]+$/, '')
const namesIn = (text: string): string[] =>
  [...text.matchAll(NAME)]
    .map(([, name]) => plainName(name!))
    .filter((name) => !['all', 'channel', 'here'].includes(name))

const signedOut = (chat: Chat): Promise<void> =>
  chat.status({ state: 'signed-out', text: 'Mattermost does not know this token.' })

async function send(
  api: MattermostApi,
  me: User,
  post: Outgoing,
  signal: AbortSignal
): Promise<Sent> {
  const files = (post.files ?? []).map((file) => api.upload(post.chat, file, signal))
  // A quiet post does not count as unread either.
  const sent = await api.call<Post>(post.working ? '/posts?silent=true' : '/posts', {
    signal,
    body: {
      channel_id: post.chat,
      root_id: post.thread ?? post.replyTo ?? '',
      message: post.text,
      file_ids: await Promise.all(files),
      // For a short while Mattermost gives back the first post instead of making a second one.
      pending_post_id: `${me.id}:${post.id}`
    }
  })
  return { id: sent.id, thread: sent.root_id || undefined, sentAt: sent.create_at }
}

/** What became of a call, in the words of Orca. */
async function answer<T>(chat: Chat, call: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ...(await call()), kind: 'done' }
  } catch (error) {
    if (neverSent(error)) {
      return { kind: 'later' }
    }
    if (!(error instanceof ApiError) || error.status >= 500) {
      return { kind: 'unknown' }
    }
    if (error.status === 401) {
      await signedOut(chat)
      return { kind: 'later' }
    }
    if (error.status === 429) {
      return { kind: 'later', afterMs: error.retryAfterMs }
    }
    // The thread is gone with its first message.
    const isGone = error.id === 'api.post.create_post.root_id.app_error'
    const why = isGone ? 'gone' : /message_length/.test(error.id) ? 'too-long' : 'refused'
    return { kind: 'never', why, text: error.message }
  }
}

/** Passes on what people write: first what came while nobody listened, then the new posts. */
class Reader {
  private readonly users = new Map<string, Promise<User>>()
  private readonly channels = new Map<string, Promise<Channel>>()
  /** Until the missed posts are read. */
  private waiting: Post[] | null = []

  constructor(
    private readonly api: MattermostApi,
    private readonly me: User,
    private readonly chat: Chat
  ) {}

  posted(post: Post): void {
    if (this.waiting) {
      this.waiting.push(post)
    } else if (this.isFromPerson(post)) {
      void this.chat.received(this.read(post)).catch(() => {})
    }
  }

  start(missed: Post[]): void {
    const posts = [...missed, ...(this.waiting ?? [])]
    this.waiting = null
    posts.forEach((post) => this.posted(post))
  }

  async missed(seen?: Seen): Promise<Post[]> {
    if (!seen) {
      return []
    }
    const channels = await this.api.call<Channel[]>(`/users/${this.me.id}/channels`)
    const found: Post[] = []
    for (const { id, last_post_at } of channels) {
      const last = seen.chats[id]?.sentAt ?? seen.since
      if (last !== undefined && last_post_at >= last) {
        // Only later than `since`, and also old posts that were edited.
        const path = `/channels/${id}/posts?since=${last - 1}`
        const { posts } = await this.api.call<{ posts: Record<string, Post> }>(path)
        found.push(...Object.values(posts).filter((post) => post.create_at >= last))
      }
    }
    return found.sort((a, b) => a.create_at - b.create_at)
  }

  private isFromPerson({ user_id, type, delete_at, props }: Post): boolean {
    // Somebody else's program writes under the name of a person: never take that for the person.
    const isProgram = ['from_webhook', 'from_plugin', 'from_oauth_app'].some((key) => props?.[key])
    return user_id !== this.me.id && !type && !delete_at && !isProgram
  }

  private async read(post: Post): Promise<Incoming> {
    const [channel, author, threadStart] = await Promise.all([
      this.channel(post.channel_id),
      this.user(post.user_id),
      post.root_id ? this.root(post.root_id) : undefined
    ])
    const names = namesIn(post.message)
    const isForMe = names.includes(this.me.username)
    const isDirect = channel.type === 'D'
    const text = this.withoutMention(post.message)
    return {
      id: post.id,
      chat: {
        id: channel.id,
        kind: isDirect ? 'direct' : 'group',
        name: isDirect ? undefined : channel.display_name
      },
      thread: post.root_id || undefined,
      threadStart,
      sender: this.person(author),
      sentAt: post.create_at,
      text,
      forwarded: await this.passedOn(post),
      tags: await this.readTags(text),
      files: post.metadata?.files,
      addressed: isForMe ? 'me' : names.length > 0 ? 'others' : 'nobody'
    }
  }

  /** People of the whole server, or the channels the bot is in. */
  async find(
    { text, want }: { text: string; want: 'people' | 'groups' },
    signal: AbortSignal
  ): Promise<{ people?: Person[]; chats?: (Place & { kind: 'group' })[] }> {
    const term = text.trim().replace(/^@/, '')
    if (want === 'people') {
      const body = { term, limit: MOST_FOUND }
      const users = await this.api.call<User[]>('/users/search', { body, signal })
      return { people: users.map((user) => this.person(user)) }
    }
    const channels = await this.api.call<Channel[]>(`/users/${this.me.id}/channels`, { signal })
    return {
      chats: channels
        .filter(({ type }) => type !== 'D')
        .filter(({ display_name }) => display_name.toLowerCase().includes(term.toLowerCase()))
        .slice(0, MOST_FOUND)
        .map(({ id, display_name }) => ({ id, kind: 'group', name: display_name }))
    }
  }

  /** Mattermost forwards a post as a link, and shows the post below it. */
  private passedOn(post: Post): Promise<Quote[]> {
    const posts = (post.metadata?.embeds ?? []).flatMap(({ type, data }) =>
      type === 'permalink' && data?.post ? [data.post] : []
    )
    return Promise.all(
      posts.map(async ({ id, user_id, message }) => ({
        id,
        sender: this.person(await this.user(user_id)),
        text: message
      }))
    )
  }

  /** What the thread is about. */
  private async root(id: string) {
    try {
      const post = await this.api.call<Post>(`/posts/${id}`)
      const sender = this.person(await this.user(post.user_id))
      return { id, text: post.message, files: post.metadata?.files, sender }
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) {
        return { id }
      }
      throw error
    }
  }

  /** Mattermost knows a tag by the username in the text. */
  async withTags({ text, tags = [] }: Outgoing): Promise<string> {
    let tagged = ''
    let end = 0
    for (const { offset, length, person } of tags) {
      tagged += `${text.slice(end, offset)}@${(await this.user(person)).username}`
      end = offset + length
    }
    return tagged + text.slice(end)
  }

  /** The other way round; a name that nobody has is no tag. */
  private async readTags(text: string): Promise<Tag[]> {
    const names = [...new Set(namesIn(text))]
    const users =
      names.length > 0 ? await this.api.call<User[]>('/users/usernames', { body: names }) : []
    return [...text.matchAll(NAME)].flatMap(({ 1: name = '', index }) => {
      const user = users.find(({ username }) => username === plainName(name))
      return user ? [{ offset: index, length: user.username.length + 1, person: user.id }] : []
    })
  }

  /** What was said before a message, in its thread or outside of all. */
  async before(
    { chat, thread, before }: { chat: string; thread?: string; before?: string },
    limit: number,
    signal: AbortSignal
  ): Promise<Incoming[]> {
    const until = before && (await this.api.call<Post>(`/posts/${before}`, { signal })).create_at
    const from = before ? `&fromPost=${before}&fromCreateAt=${until}` : ''
    const path = thread
      ? `/posts/${thread}/thread?direction=up&perPage=${limit}${from}`
      : `/channels/${chat}/posts?per_page=${limit * 2}&before=${before ?? ''}`
    const { posts } = await this.api.call<{ posts: Record<string, Post> }>(path, { signal })
    const said = Object.values(posts)
      .filter((post) => post.id !== before && !post.type && !post.delete_at)
      .filter((post) => thread || !post.root_id)
      .sort((a, b) => a.create_at - b.create_at)
      .slice(-limit)
    return Promise.all(
      said.map(async (post) => ({
        id: post.id,
        chat: { id: chat, kind: 'group' as const },
        thread: post.root_id || undefined,
        sender: this.person(await this.user(post.user_id)),
        sentAt: post.create_at,
        text: post.message,
        forwarded: await this.passedOn(post),
        addressed: 'nobody' as const
      }))
    )
  }

  private withoutMention(text: string): string {
    return text.replace(new RegExp(`(?<![\\w@])@${this.me.username}(?![\\w-])`, 'gi'), '').trim()
  }

  private person(user: User): Person {
    return {
      id: user.id,
      name: nameOf(user),
      handle: `@${user.username}`,
      bot: user.is_bot || undefined
    }
  }

  private user(id: string): Promise<User> {
    return cached(this.users, id, () => this.api.call<User>(`/users/${id}`))
  }

  private channel(id: string): Promise<Channel> {
    return cached(this.channels, id, () => this.api.call<Channel>(`/channels/${id}`))
  }
}

function cached<T>(known: Map<string, Promise<T>>, id: string, load: () => Promise<T>): Promise<T> {
  const found = known.get(id) ?? load()
  known.set(id, found)
  found.catch(() => known.delete(id))
  return found
}
