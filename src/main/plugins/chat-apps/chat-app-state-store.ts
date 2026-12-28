import { join } from 'node:path'
import { z } from 'zod'
import { pluginIdPart } from '#shared/connectors/plugin-chat-accounts'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../../bots/core/profile-state-root'
import { ConnectorStateFile } from '../../local-connectors/connector-state-file'

const SEEN_MS = 7 * 24 * 60 * 60 * 1_000
const MAX_SEEN = 50_000
const MAX_CHAINED = 20_000
const MAX_PEOPLE = 5_000
const MAX_GROUPS = 5_000
/** What must be safe is flushed; the rest may wait, as each write is the whole file. */
const WRITE_AFTER_MS = 2_000

const planSchema = lazyZodSchema(() =>
  z.object({
    posts: z.array(
      z.object({ id: z.string(), text: z.string(), tried: z.literal(true).optional() })
    ),
    lateTold: z.literal(true).optional(),
    unsureTold: z.literal(true).optional()
  })
)
/** What is left to send of an answer, first post first. `tried`: it was on its way, and nobody knows
 *  whether it arrived; the owner decides, as it could appear twice. */
export type ChatAppPlan = z.infer<typeof planSchema>

const stateSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    seen: z.array(z.tuple([z.string(), z.number()])),
    chained: z.array(z.tuple([z.string(), z.string()])),
    people: z.array(
      z.tuple([
        z.string(),
        z.object({ id: z.string(), name: z.string().optional(), bot: z.boolean().optional() })
      ])
    ),
    groups: z.array(z.string()),
    threads: z.array(z.tuple([z.string(), z.string()])).default([]),
    plans: z.array(z.tuple([z.string(), planSchema])).default([])
  })
)
type Person = ChatIncoming['sender']

export const chatAppStatePath = (userDataPath?: string): string =>
  join(connectorStateFolder('chat-apps', userDataPath), 'state.json')

const keyOf = (account: string, ...ids: string[]): string =>
  [account, ...ids.map(pluginIdPart)].join(':')

/** Puts it last and drops the first ones that are too many. */
function keep<T>(map: Map<string, T>, key: string, value: T, max: number): void {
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
  /** Messages of the last 7 days, and when Orca took them. */
  private readonly seen = new Map<string, number>()
  /** Messages of a chain of replies, and its conversation. Kept for longer: people answer old posts. */
  private readonly chained = new Map<string, string>()
  private readonly seenPeople = new Map<string, Person>()
  private readonly groups = new Map<string, true>()
  /** Threads that the app opened for a post of ours, and the conversation that went on there. */
  private readonly threads = new Map<string, string>()
  private readonly plans = new Map<string, ChatAppPlan>()

  constructor(path: string) {
    this.file = new ConnectorStateFile({
      path,
      tag: 'chat-apps',
      debounceMs: WRITE_AFTER_MS,
      read: (raw) => this.read(raw),
      serialize: () =>
        JSON.stringify({
          version: 1,
          seen: [...this.seen],
          chained: [...this.chained],
          people: [...this.seenPeople],
          groups: [...this.groups.keys()],
          threads: [...this.threads],
          plans: [...this.plans]
        })
    })
  }

  /** Rejects while the file cannot be read: without it a message could be answered twice. */
  async ready(): Promise<void> {
    if (!this.file.loaded) {
      await this.file.load()
      if (!this.file.loaded) {
        throw new Error('the state of the chat apps could not be read')
      }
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

  isGroup(account: string, chat: ChatIncoming['chat']): boolean {
    const key = keyOf(account, chat.id)
    const known = this.groups.has(key)
    // The kind of a chat never changes, so once a group it stays one, whatever is said later.
    if (known || chat.kind === 'group') {
      keep(this.groups, key, true, MAX_GROUPS)
      if (!known) {
        this.file.changed()
      }
      return true
    }
    return false
  }

  wasTaken(account: string, chat: string, message: string): boolean {
    const key = keyOf(account, chat, message)
    return this.seen.has(key) || this.chained.has(key)
  }

  chainOf(account: string, chat: string, message: string): string | undefined {
    return this.chained.get(keyOf(account, chat, message))
  }

  take(account: string, chat: string, message: string, chain: string | null, now: number): void {
    const key = keyOf(account, chat, message)
    if (chain) {
      keep(this.chained, key, chain, MAX_CHAINED)
    } else {
      keep(this.seen, key, now, MAX_SEEN)
    }
    for (const [old, at] of this.seen) {
      if (now - at < SEEN_MS) {
        break
      }
      this.seen.delete(old)
    }
    this.file.changed()
  }

  threadOpened(account: string, chat: string, thread: string, conversation: string): void {
    keep(this.threads, keyOf(account, chat, thread), conversation, MAX_CHAINED)
    this.file.changed()
  }

  conversationOf(account: string, chat: string, thread: string): string | undefined {
    return this.threads.get(keyOf(account, chat, thread))
  }

  /** The last one, as each question of a chain may have opened its own. */
  threadOf(account: string, chat: string, conversation: string): string | undefined {
    const prefix = keyOf(account, chat, '')
    const key = [...this.threads].findLast(
      ([id, to]) => to === conversation && id.startsWith(prefix)
    )?.[0]
    return key && decodeURIComponent(key.slice(prefix.length))
  }

  plan(answer: string): ChatAppPlan | undefined {
    return this.plans.get(answer)
  }

  setPlan(answer: string, plan: ChatAppPlan | null): void {
    if (plan) {
      this.plans.set(answer, plan)
    } else {
      this.plans.delete(answer)
    }
    this.file.changed()
  }

  met(account: string, person: Person): void {
    const key = keyOf(account, person.id)
    const known = this.seenPeople.get(key)
    const { id, name = known?.name, bot } = person
    keep(this.seenPeople, key, { id, name, bot }, MAX_PEOPLE)
    if (!known || known.name !== name) {
      this.file.changed()
    }
  }

  /** Whoever wrote last comes first. */
  people(account: string): Person[] {
    return [...this.seenPeople]
      .flatMap(([key, person]) => (key.startsWith(`${account}:`) ? [person] : []))
      .toReversed()
  }

  forget(account: string): void {
    for (const map of [
      this.seen,
      this.chained,
      this.seenPeople,
      this.groups,
      this.threads,
      this.plans
    ]) {
      for (const key of map.keys()) {
        if (key.startsWith(`${account}:`)) {
          map.delete(key)
        }
      }
    }
    this.file.changed()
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
    data.seen.forEach(([key, at]) => this.seen.set(key, at))
    data.chained.forEach(([key, chain]) => this.chained.set(key, chain))
    data.people.forEach(([key, person]) => this.seenPeople.set(key, person))
    data.groups.forEach((key) => this.groups.set(key, true))
    data.threads.forEach(([key, conversation]) => this.threads.set(key, conversation))
    data.plans.forEach(([answer, plan]) => this.plans.set(answer, plan))
    return 'ok'
  }
}
