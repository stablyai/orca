import { join } from 'node:path'
import { z } from 'zod'
import { pluginIdPart } from '#shared/connectors/plugin-chat-accounts'
import type { ChatIncoming, ChatSeen } from '#shared/plugins/workers/plugin-chat-protocol'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../../bots/core/profile-state-root'
import { ConnectorStateFile } from '../../local-connectors/connector-state-file'
import {
  firstGroupId,
  groupIdNow,
  noteMovedGroup,
  readMovedGroups,
  type MovedGroups
} from '../../local-connectors/moved-groups'

const SEEN_MS = 7 * 24 * 60 * 60 * 1_000
/** For each account, so that a loud room of one pushes nothing out of another. */
const MAX_SEEN = 10_000
const MAX_CHAINED = 10_000
const MAX_PEOPLE = 5_000
const MAX_MEMBERS = 10_000
/** From then on no chat can move any more: nobody would know which ones were there before. */
const MAX_CHATS = 10_000
const MAX_LAST = 5_000
/** Behind the id of a chat of two: the group that it became. */
const GROWN = '~group'
/** Of one group, ever. Only a plugin that is broken needs more. */
const MAX_MOVES = 20
/** One of a chat that was deleted meanwhile stays behind. */
const MAX_PLANS = 1_000
const MAX_QUESTIONS = 1_000
/** What must be safe is flushed; the rest may wait, as each write is the whole file. */
const WRITE_AFTER_MS = 2_000

const personSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    name: z.string().optional(),
    handle: z.string().optional(),
    bot: z.boolean().optional()
  })
)
const planSchema = lazyZodSchema(() =>
  z.object({
    posts: z.array(
      z.object({ id: z.string(), text: z.string(), tried: z.literal(true).optional() })
    ),
    /** Opened by the app for this answer, in a chat of two. */
    thread: z.string().optional(),
    lateTold: z.literal(true).optional(),
    /** The question or its thread is gone. */
    alone: z.literal(true).optional()
  })
)
/** What is left to send of an answer, first post first. `tried`: it was on its way, and nobody knows
 *  whether it arrived. */
export type ChatAppPlan = z.infer<typeof planSchema>
const workingSchema = lazyZodSchema(() =>
  z.object({
    statusRef: z.object({ chat: z.string(), thread: z.string().optional(), message: z.string() }),
    deliveryIds: z.array(z.string()),
    conversation: z.string(),
    isSign: z.literal(true).optional()
  })
)
/** A "working" post that is still to be taken away, or a sign on a question, and what it is for. */
export type ChatAppShown = z.infer<typeof workingSchema>
const accountSchema = lazyZodSchema(() =>
  z.object({
    seen: z.array(z.tuple([z.string(), z.number()])),
    chained: z.array(z.tuple([z.string(), z.string()])),
    people: z.array(personSchema),
    /** Who was seen in which chat, with the name used there. */
    members: z.array(z.tuple([z.string(), z.string()])).default([]),
    groups: z.array(z.string()),
    directs: z.array(z.string()).optional(),
    /** Chats of two that somebody joined. */
    grown: z.array(z.string()).default([]),
    /** Of direct chats: who is there with the bot. */
    partners: z.array(z.tuple([z.string(), z.string()])).default([]),
    chatNames: z.array(z.tuple([z.string(), z.string()])).default([]),
    threads: z.array(z.tuple([z.string(), z.string()])).default([]),
    plans: z.array(z.tuple([z.string(), planSchema])).default([]),
    questions: z.array(z.tuple([z.string(), z.literal(true)])).default([]),
    working: z.array(z.tuple([z.string(), workingSchema])).default([]),
    moved: z.unknown().optional(),
    datesPosts: z.boolean().optional(),
    since: z.number().optional(),
    last: z
      .array(
        z.tuple([z.string(), z.object({ message: z.string(), sentAt: z.number().optional() })])
      )
      .default([])
  })
)
const stateSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(1), accounts: z.record(z.string(), accountSchema) })
)
type Person = ChatIncoming['sender']

/** What Orca knows of one account. The key of a message is its chat and its id. */
class AccountState {
  /** Messages of the last 7 days, and when Orca took them. */
  readonly seen: Map<string, number>
  /** Messages of a chain of replies, and its conversation. Kept for longer: people answer old posts. */
  readonly chained: Map<string, string>
  readonly people: Map<string, Person>
  readonly members: Map<string, string>
  readonly groups: Set<string>
  readonly directs: Set<string>
  readonly grown: Set<string>
  readonly partners: Map<string, string>
  readonly chatNames: Map<string, string>
  /** Threads that the app opened for a post of ours, and the conversation that went on there. */
  readonly threads: Map<string, string>
  readonly plans: Map<string, ChatAppPlan>
  /** Posts that showed a question: a reply to a closed one must not become an order. */
  readonly questions: Map<string, true>
  readonly working: Map<string, ChatAppShown>
  readonly moved: MovedGroups
  /** Whether the app says when a post was sent. */
  datesPosts: boolean | undefined
  /** When the first message that Orca took was written, by the clock of the app. */
  since: number | undefined
  /** The newest message that Orca took in each chat. */
  readonly last: Map<string, ChatSeen['chats'][string]>

  constructor(saved?: z.infer<typeof accountSchema>) {
    this.seen = new Map(saved?.seen)
    this.chained = new Map(saved?.chained)
    this.people = new Map(saved?.people.map((person) => [person.id, person]))
    this.members = new Map(saved?.members)
    this.groups = new Set(saved?.groups)
    // An older file only says which chats are groups.
    this.directs = new Set(
      saved?.directs ?? saved?.last.map(([chat]) => chat).filter((chat) => !this.groups.has(chat))
    )
    this.grown = new Set(saved?.grown)
    this.partners = new Map(saved?.partners)
    this.chatNames = new Map(saved?.chatNames)
    this.threads = new Map(saved?.threads)
    this.plans = new Map(saved?.plans)
    this.questions = new Map(saved?.questions)
    this.working = new Map(saved?.working)
    this.moved = readMovedGroups(saved?.moved, (id) => id !== '')
    this.datesPosts = saved?.datesPosts
    this.since = saved?.since
    this.last = new Map(saved?.last)
  }

  toJSON(): z.infer<typeof accountSchema> {
    return {
      seen: [...this.seen],
      chained: [...this.chained],
      people: [...this.people.values()],
      members: [...this.members],
      groups: [...this.groups],
      directs: [...this.directs],
      grown: [...this.grown],
      partners: [...this.partners],
      chatNames: [...this.chatNames],
      threads: [...this.threads],
      plans: [...this.plans],
      questions: [...this.questions],
      working: [...this.working],
      moved: this.moved,
      datesPosts: this.datesPosts,
      since: this.since,
      last: [...this.last]
    }
  }
}

export const chatAppStatePath = (userDataPath?: string): string =>
  join(connectorStateFolder('chat-apps', userDataPath), 'state.json')

const messageKey = (chat: string, message: string): string =>
  [chat, message].map(pluginIdPart).join(':')

/** Puts it last and drops the first ones that are too many. */
export function keep<T>(map: Map<string, T>, key: string, value: T, max: number): void {
  map.delete(key)
  map.set(key, value)
  while (map.size > max) {
    map.delete(map.keys().next().value!)
  }
}

/** What Orca remembers of the chats of plugin accounts: ids and names, and what it still has to send
 *  there. Never a text that somebody wrote. */
export class ChatAppStateStore {
  private readonly file: ConnectorStateFile
  private closed = false
  private accounts = new Map<string, AccountState>()

  constructor(path: string) {
    this.file = new ConnectorStateFile({
      path,
      tag: 'chat-apps',
      debounceMs: WRITE_AFTER_MS,
      read: (raw) => this.read(raw),
      serialize: () => JSON.stringify({ version: 1, accounts: Object.fromEntries(this.accounts) })
    })
  }

  /** Rejects while the file cannot be read: without it a message could be answered twice. */
  async ready(): Promise<void> {
    await this.file.load()
    if (!this.file.loaded) {
      throw new Error('the state of the chat apps could not be read')
    }
  }

  /** Resolves once everything so far is on the disk. */
  async saved(): Promise<void> {
    if (this.closed) {
      throw new Error('Orca is quitting')
    }
    await this.file.flush({ throwOnError: true })
  }

  close(): void {
    this.closed = true
    this.file.close()
  }

  /** The chat as Orca knows it. A chat of two that somebody joined is a group from then on, and a new
   *  one: under this id Orca never saw it. */
  inOrca(account: string, chat: ChatIncoming['chat']): ChatIncoming['chat'] {
    if (chat.kind === 'group' && this.isDirect(account, chat.id)) {
      this.grew(account, chat.id)
    }
    const id = this.idInOrca(account, chat.id)
    return id === chat.id ? chat : { ...chat, id, kind: 'group' }
  }

  idInOrca = (account: string, id: string): string =>
    this.accounts.get(account)?.grown.has(id) ? id + GROWN : id

  /** The id that the app knows; null for a chat of two that is over because somebody joined. */
  inApp(account: string, id: string): string | null {
    const { grown } = this.accounts.get(account) ?? {}
    const first = id.endsWith(GROWN) ? id.slice(0, -GROWN.length) : id
    return grown?.has(id) ? null : grown?.has(first) ? first : id
  }

  /** For good, and also for one that Orca never saw: an older message may still call it direct. */
  grew(account: string, chat: string): void {
    const { grown, groups, partners } = this.of(account)
    if (!groups.has(chat) && !grown.has(chat)) {
      grown.add(chat)
      partners.delete(chat)
      this.file.changed()
    }
  }

  /** The kind of a chat never changes, so what it was first stays, whatever is said later. */
  isGroup(account: string, chat: ChatIncoming['chat']): boolean {
    const { groups, directs } = this.of(account)
    this.called(account, chat)
    if (groups.has(chat.id) || directs.has(chat.id)) {
      return groups.has(chat.id)
    }
    const isGroup = chat.kind === 'group'
    if (groups.size + directs.size < MAX_CHATS) {
      const known = isGroup ? groups : directs
      known.add(chat.id)
      this.file.changed()
    }
    return isGroup
  }

  /** Its name, also of a group that only a search brought. */
  called(account: string, { id, name }: ChatIncoming['chat']): void {
    const { chatNames } = this.of(account)
    if (name && chatNames.get(id) !== name) {
      keep(chatNames, id, name, MAX_CHATS)
      this.file.changed()
    }
  }

  group = (account: string, id: string): ChatIncoming['chat'] => ({
    id,
    kind: 'group',
    name: this.accounts.get(account)?.chatNames.get(id)
  })

  /** The groups that Orca had a message from, the newest first, under the ids of now. */
  groupsOf(account: string): ChatIncoming['chat'][] {
    const { groups } = this.accounts.get(account) ?? {}
    return [...(groups ?? [])]
      .toReversed()
      .filter((id) => this.chatNow(account, id) === id)
      .map((id) => this.group(account, id))
  }

  isDirect = (account: string, chat: string): boolean =>
    this.accounts.get(account)?.directs.has(chat) ?? false

  /** The chat of two with somebody, once they wrote there or the app opened it. */
  directWith(account: string, person: string): string | undefined {
    const { partners } = this.accounts.get(account) ?? {}
    return [...(partners ?? [])].findLast(([, partner]) => partner === person)?.[0]
  }

  /** False when it is not known as a chat of two, or is somebody else's: whoever was there first stays
   *  its partner. */
  isWith(account: string, chat: string, person: string): boolean {
    const { directs, partners, grown } = this.of(account)
    if (!directs.has(chat) || grown.has(chat)) {
      return false
    }
    const known = partners.get(chat)
    if (known === undefined) {
      partners.set(chat, person)
      this.file.changed()
    }
    return known === undefined || known === person
  }

  lastAt = (account: string, chat: string): number =>
    this.accounts.get(account)?.last.get(chat)?.sentAt ?? 0

  movedGroups = (account: string): MovedGroups => this.accounts.get(account)?.moved ?? []

  /** The first id of a chat. What Orca knows of it stays under that one; only its messages have the
   *  id that the app uses now. */
  homeOf = (account: string, chat: string): string => firstGroupId(this.movedGroups(account), chat)

  chatNow = (account: string, home: string): string => groupIdNow(this.movedGroups(account), home)

  /** False when it changes nothing. Only from a group that Orca knows to an id that it never saw:
   *  so nobody gets into another chat, and no chat of two becomes a group. */
  moved(account: string, from: string, to: string): boolean {
    const { moved, groups, directs, last, chatNames } = this.of(account)
    const isNew = !groups.has(to) && !directs.has(to) && groups.size + directs.size < MAX_CHATS
    const home = firstGroupId(moved, from)
    const isTooOften = moved.filter(([, first]) => first === home).length >= MAX_MOVES
    if (!isNew || isTooOften || !groups.has(from) || !noteMovedGroup(moved, from, to)) {
      return false
    }
    groups.add(to)
    const name = chatNames.get(from)
    if (name) {
      keep(chatNames, to, name, MAX_CHATS)
    }
    // There is nothing to fetch any more.
    last.delete(from)
    this.file.changed()
    return true
  }

  wasTaken(account: string, chat: string, message: string): boolean {
    const state = this.accounts.get(account)
    const key = messageKey(chat, message)
    return Boolean(
      state?.seen.has(key) || state?.chained.has(key) || state?.last.get(chat)?.message === message
    )
  }

  chainOf(account: string, chat: string, message: string): string | undefined {
    return this.accounts.get(account)?.chained.get(messageKey(chat, message))
  }

  take(account: string, chat: string, message: string, chain: string | null, now: number): void {
    const { seen, chained } = this.of(account)
    const key = messageKey(chat, message)
    if (chain) {
      keep(chained, key, chain, MAX_CHAINED)
    } else {
      keep(seen, key, now, MAX_SEEN)
    }
    for (const [old, at] of seen) {
      if (now - at < SEEN_MS) {
        break
      }
      seen.delete(old)
    }
    this.file.changed()
  }

  /** Undefined until the first message: what was written before is nobody's question. */
  seen(account: string): ChatSeen | undefined {
    const { since, last } = this.accounts.get(account) ?? {}
    const inApp = [...(last ?? [])].map(([id, at]) => [this.inApp(account, id) ?? id, at] as const)
    return last?.size ? { since, chats: Object.fromEntries(inApp) } : undefined
  }

  /** For a new message. Never goes back when the app brings an older one late. */
  passed(account: string, { id: message, chat, sentAt }: ChatIncoming): void {
    const state = this.of(account)
    state.since ??= sentAt
    const isLeft = this.chatNow(account, chat.id) !== chat.id
    if (!isLeft && (sentAt ?? Infinity) >= (state.last.get(chat.id)?.sentAt ?? 0)) {
      keep(state.last, chat.id, { message, sentAt }, MAX_LAST)
    }
    this.file.changed()
  }

  wasQuestion(account: string, chat: string, post: string): boolean {
    return this.accounts.get(account)?.questions.has(messageKey(chat, post)) ?? false
  }

  asked(account: string, chat: string, post: string): void {
    keep(this.of(account).questions, messageKey(chat, post), true, MAX_QUESTIONS)
    this.file.changed()
  }

  posted(account: string, sentAt: number | undefined): void {
    // Never `of`: the account may be gone by now.
    const state = this.accounts.get(account)
    if (state && state.datesPosts !== (sentAt !== undefined)) {
      state.datesPosts = sentAt !== undefined
      this.file.changed()
    }
  }

  /** Whether the app says when messages were written, theirs and ours. */
  datesAll(account: string): boolean {
    const state = this.accounts.get(account)
    return state?.since !== undefined && state.datesPosts === true
  }

  threadOpened(account: string, chat: string, thread: string, conversation: string): void {
    keep(this.of(account).threads, messageKey(chat, thread), conversation, MAX_CHAINED)
    this.file.changed()
  }

  conversationOf(account: string, chat: string, thread: string): string | undefined {
    return this.accounts.get(account)?.threads.get(messageKey(chat, thread))
  }

  /** The last one, as each question of a chain may have opened its own. */
  threadOf(account: string, chat: string, conversation: string): string | undefined {
    const prefix = messageKey(chat, '')
    const key = [...(this.accounts.get(account)?.threads ?? [])].findLast(
      ([id, to]) => to === conversation && id.startsWith(prefix)
    )?.[0]
    return key && decodeURIComponent(key.slice(prefix.length))
  }

  plan(account: string, answer: string): ChatAppPlan | undefined {
    return this.accounts.get(account)?.plans.get(answer)
  }

  setPlan(account: string, answer: string, plan: ChatAppPlan | null): void {
    const { plans } = this.of(account)
    if (plan) {
      keep(plans, answer, plan, MAX_PLANS)
    } else {
      plans.delete(answer)
    }
    this.file.changed()
  }

  shown(account: string): ChatAppShown[] {
    return [...(this.accounts.get(account)?.working.values() ?? [])]
  }

  /** One without a question is to be taken away. */
  setShown(account: string, shown: ChatAppShown, isOver?: true): void {
    // Never `of`: the account may be gone by now.
    const working = this.accounts.get(account)?.working
    const key = messageKey(shown.statusRef.chat, shown.statusRef.message)
    if (working && !isOver) {
      keep(working, key, shown, MAX_PLANS)
    } else {
      working?.delete(key)
    }
    this.file.changed()
  }

  met(account: string, person: Person, chat: string): void {
    const { id, name, handle, bot } = person
    this.metIn(account, chat, person)
    const { people } = this.of(account)
    const known = people.get(id)
    keep(
      people,
      id,
      { id, name: name ?? known?.name, handle: handle ?? known?.handle, bot },
      MAX_PEOPLE
    )
    const isNew = (name && known?.name !== name) || (handle && known?.handle !== handle)
    if (!known || isNew || known.bot !== bot) {
      this.file.changed()
    }
  }

  /** The name of somebody who wrote in a chat or was tagged there, and nothing more than that. */
  metIn(account: string, chat: string, { id, name = '' }: Person): void {
    const { members } = this.of(account)
    const key = messageKey(chat, id)
    const known = members.get(key)
    keep(members, key, name || known || '', MAX_MEMBERS)
    if (members.get(key) !== known) {
      this.file.changed()
    }
  }

  /** Undefined for somebody who was never seen in that chat. */
  nameIn(account: string, chat: string, person: string): string | undefined {
    return this.accounts.get(account)?.members.get(messageKey(chat, person))
  }

  /** Whoever wrote last comes first. */
  people(account: string): Person[] {
    return [...(this.accounts.get(account)?.people.values() ?? [])].toReversed()
  }

  forget(account: string): void {
    this.accounts.delete(account)
    this.file.changed()
  }

  private of(account: string): AccountState {
    const state = this.accounts.get(account) ?? new AccountState()
    this.accounts.set(account, state)
    return state
  }

  private read(raw: string): 'ok' | 'corrupt' | 'newer' {
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      return 'corrupt'
    }
    const { data } = stateSchema.safeParse(json)
    if (!data) {
      const { data: other } = z.object({ version: z.number() }).safeParse(json)
      return other && other.version > 1 ? 'newer' : 'corrupt'
    }
    this.accounts = new Map(
      Object.entries(data.accounts).map(([id, saved]) => [id, new AccountState(saved)])
    )
    return 'ok'
  }
}
