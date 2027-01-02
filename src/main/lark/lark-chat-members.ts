// Everyone in one Feishu/Lark chat, people and bots, by the open_id this app sees: cached per chat.
import { BoundedMap } from '#shared/collections/bounded-map'
import {
  asLarkRecord,
  asLarkString,
  isLarkTransientError,
  type LarkRawRecord
} from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'

const MAX_MEMBER_PAGES = 5
const MAX_MEMBER_SEARCH_PAGES = 100
const MAX_CACHED_CHATS = 100
const RETRY_AFTER_MS = 60_000
const MENTION_MEMBER_RETRY_DELAYS_MS = [2_000, 4_000] as const
const NO_RETRY = { maxRateLimitRetries: 0 }

export type LarkChatClient = Pick<LarkRestClient, 'appId' | 'authedGet' | 'listChatMembers'>

/** Names by open_id: empty for someone Feishu gave no name. */
export type LarkChatNames = ReadonlyMap<string, string>

/** Who can be tagged there, and whether the full list loaded without a failure. */
export type LarkChatMembersState = {
  names: LarkChatNames
  complete: boolean
}

export type LarkChatMembersLookupOptions = {
  waitMs?: number
  maxAgeMs?: number
  retryDelaysMs?: readonly number[]
  sleep?: (ms: number) => Promise<void>
}

type LoadStatus = 'loading' | 'ready' | 'failed' | 'truncated'
type CachedNames = {
  at: number
  status: LoadStatus
  /** Filled page by page. */
  soFar: LarkChatNames
  all: Promise<LarkChatNames>
}
const chatMembers = new BoundedMap<string, CachedNames>({ maxEntries: MAX_CACHED_CHATS })

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.()
  })

type Page = {
  /** `appId`: a bot, by the app it belongs to. */
  items: { openId: string; name: string; appId?: string }[]
  hasMore: boolean
  pageToken?: string
}

const actorsOf = (list: unknown): Page['items'] =>
  (Array.isArray(list) ? list : []).flatMap((raw: unknown) => {
    const rec = asLarkRecord(raw)
    const openId = asLarkString(rec?.member_id)
    const appId = asLarkString(rec?.app_id)
    return openId
      ? [{ openId, name: asLarkString(rec?.name) ?? '', ...(appId ? { appId } : {}) }]
      : []
  })

export async function listLarkChatMemberPage(
  client: Omit<LarkChatClient, 'appId'>,
  chatId: string,
  pageToken?: string
): Promise<Page> {
  const query = new URLSearchParams({
    member_id_type: 'open_id',
    page_size: '100',
    ...(pageToken ? { page_token: pageToken } : {})
  })
  const path = `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}/members/list?${query}`
  let data: LarkRawRecord | null
  try {
    data = asLarkRecord((await client.authedGet(path, NO_RETRY)).data)
  } catch (error) {
    if (isLarkTransientError(error)) {
      throw error
    }
    // An app that may not list bots still lists people.
    return client.listChatMembers(chatId, { pageSize: 100, pageToken, ...NO_RETRY })
  }
  return {
    items: [...actorsOf(data?.users), ...actorsOf(data?.bots)],
    hasMore: data?.has_more === true,
    pageToken: asLarkString(data?.page_token)
  }
}

/** Who is in the chat; after `waitMs`, those read so far, while the rest still loads for next time. */
export async function larkChatMembersWithin(
  client: LarkChatClient,
  chatId: string,
  waitMs: number,
  maxAgeMs = Infinity
): Promise<LarkChatNames> {
  return (await larkChatMembersWithinState(client, chatId, waitMs, maxAgeMs)).names
}

/** Like `larkChatMembersWithin`, also saying whether the full member list loaded in time. */
export function larkChatMembersWithinState(
  client: LarkChatClient,
  chatId: string,
  waitMs: number,
  maxAgeMs = Infinity
): Promise<LarkChatMembersState> {
  const entry = loadLarkChatMembers(client, chatId, maxAgeMs)
  return waitForLoad(entry, waitMs)
}

/**
 * For outbound mentions: waits for a complete member list, retrying failed or timed-out loads with
 * bounded backoff. After retries, reports what was read and `complete: false` so callers don't degrade
 * an unresolved id as "not in the chat".
 */
export async function larkChatMembersForMentions(
  client: LarkChatClient,
  chatId: string,
  options: LarkChatMembersLookupOptions = {}
): Promise<LarkChatMembersState> {
  const waitMs = options.waitMs ?? 2_000
  const delays = options.retryDelaysMs ?? MENTION_MEMBER_RETRY_DELAYS_MS
  const sleep = options.sleep ?? defaultSleep
  let state: LarkChatMembersState = { names: new Map(), complete: false }
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    if (attempt > 0) {
      await sleep(delays[attempt - 1] ?? 0)
    }
    const entry = loadLarkChatMembers(client, chatId, options.maxAgeMs ?? Infinity, {
      refreshUnavailable: true,
      maxPages: MAX_MEMBER_SEARCH_PAGES
    })
    state = await waitForLoad(entry, waitMs)
    if (state.complete) {
      return state
    }
  }
  return state
}

function waitForLoad(entry: CachedNames, waitMs: number): Promise<LarkChatMembersState> {
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (state: LarkChatMembersState) => {
      if (settled) {
        return
      }
      settled = true
      if (timer) {
        clearTimeout(timer)
      }
      resolve(state)
    }
    timer = setTimeout(() => finish({ names: entry.soFar, complete: false }), waitMs)
    entry.all.then(
      (names) => finish({ names, complete: entry.status === 'ready' }),
      () => finish({ names: entry.soFar, complete: false })
    )
  })
}

function cacheReusable(
  existing: CachedNames,
  maxAgeMs: number,
  refreshUnavailable: boolean
): boolean {
  const age = Date.now() - existing.at
  if (refreshUnavailable) {
    return (existing.status === 'ready' || existing.status === 'loading') && age < maxAgeMs
  }
  const ttl = existing.status === 'failed' ? RETRY_AFTER_MS : maxAgeMs
  return age < ttl
}

function loadLarkChatMembers(
  client: LarkChatClient,
  chatId: string,
  maxAgeMs: number,
  options: { refreshUnavailable?: boolean; maxPages?: number } = {}
): CachedNames {
  const key = `${client.appId}:${chatId}`
  const existing = chatMembers.get(key)
  if (existing && cacheReusable(existing, maxAgeMs, options.refreshUnavailable === true)) {
    return existing
  }
  const names = new Map<string, string>()
  const maxPages = options.maxPages ?? MAX_MEMBER_PAGES
  let entry: CachedNames
  const load = async (): Promise<LarkChatNames> => {
    try {
      let page: Page | undefined
      let more = false
      for (let count = 0; count < maxPages; count += 1) {
        page = await listLarkChatMemberPage(client, chatId, page?.pageToken)
        page.items.forEach((m) => names.set(m.openId, m.name === m.openId ? '' : m.name))
        if (!page.hasMore || !page.pageToken) {
          entry.status = 'ready'
          more = false
          break
        }
        more = true
      }
      if (more) {
        entry.status = 'truncated'
      }
    } catch {
      entry.status = 'failed'
    }
    return names
  }
  entry = { at: Date.now(), status: 'loading', soFar: names, all: Promise.resolve().then(load) }
  chatMembers.set(key, entry)
  return entry
}

type Membership = { at: number; there: Promise<boolean> }
const memberships = new BoundedMap<string, Membership>({ maxEntries: MAX_CACHED_CHATS })

/** Whether the person is in the chat; rejects when Lark can't say, or lists more than 10,000 members. */
export function larkChatHasMember(
  client: Pick<LarkChatClient, 'appId' | 'listChatMembers'>,
  chatId: string,
  openId: string
): Promise<boolean> {
  const key = `${client.appId}:${chatId}:${openId}`
  const known = memberships.get(key)
  if (known && Date.now() - known.at < RETRY_AFTER_MS) {
    return known.there
  }
  const look = async (): Promise<boolean> => {
    const asked = new Set<string | undefined>()
    let pageToken: string | undefined
    while (!asked.has(pageToken) && asked.size < MAX_MEMBER_SEARCH_PAGES) {
      asked.add(pageToken)
      const page = await client.listChatMembers(chatId, { pageSize: 100, pageToken, ...NO_RETRY })
      if (page.items.some((member) => member.openId === openId)) {
        return true
      }
      if (!page.hasMore) {
        return false
      }
      pageToken = page.pageToken
    }
    throw new Error('Feishu / Lark did not list every member of the chat.')
  }
  const entry: Membership = { at: Date.now(), there: look() }
  memberships.set(key, entry)
  // A failed look isn't kept: the next message asks again.
  void entry.there.catch(() => memberships.get(key) === entry && memberships.delete(key))
  return entry.there
}

const groups = new BoundedMap<string, boolean>({ maxEntries: MAX_CACHED_CHATS })

/** Whether the chat is a group, not a direct message; rejects when Lark can't say. */
export async function larkChatIsGroup(
  client: Pick<LarkChatClient, 'appId' | 'authedGet'>,
  chatId: string
): Promise<boolean> {
  const key = `${client.appId}:${chatId}`
  const known = groups.get(key)
  if (known !== undefined) {
    return known
  }
  const path = `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`
  const mode = asLarkString(asLarkRecord((await client.authedGet(path, NO_RETRY)).data)?.chat_mode)
  if (mode !== 'group' && mode !== 'topic' && mode !== 'p2p') {
    throw new Error('Feishu / Lark did not say what kind of chat it is.')
  }
  groups.set(key, mode !== 'p2p')
  return mode !== 'p2p'
}

export function clearLarkChatMembers(appId?: string): void {
  for (const key of chatMembers.keys()) {
    if (!appId || key.startsWith(`${appId}:`)) {
      chatMembers.delete(key)
    }
  }
  for (const key of groups.keys()) {
    if (!appId || key.startsWith(`${appId}:`)) {
      groups.delete(key)
    }
  }
  for (const key of memberships.keys()) {
    if (!appId || key.startsWith(`${appId}:`)) {
      memberships.delete(key)
    }
  }
}
