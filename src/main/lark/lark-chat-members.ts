// Everyone in one Feishu/Lark chat, people and bots, by the open_id this app sees: cached per chat.
import { BoundedMap } from '#shared/collections/bounded-map'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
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
const NO_RETRY = { maxRateLimitRetries: 0 }

export type LarkChatClient = Pick<LarkRestClient, 'appId' | 'authedGet' | 'listChatMembers'>

/** Names by open_id: empty for someone Feishu gave no name. */
export type LarkChatNames = ReadonlyMap<string, string>

type CachedNames = {
  at: number
  failed?: boolean
  /** Filled page by page. */
  soFar: LarkChatNames
  all: Promise<LarkChatNames>
}
const chatMembers = new BoundedMap<string, CachedNames>({ maxEntries: MAX_CACHED_CHATS })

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
export function larkChatMembersWithin(
  client: LarkChatClient,
  chatId: string,
  waitMs: number,
  maxAgeMs = Infinity
): Promise<LarkChatNames> {
  const { all, soFar } = loadLarkChatMembers(client, chatId, maxAgeMs)
  return withTimeout(all, waitMs, soFar)
}

function loadLarkChatMembers(
  client: LarkChatClient,
  chatId: string,
  maxAgeMs: number
): CachedNames {
  const key = `${client.appId}:${chatId}`
  const existing = chatMembers.get(key)
  if (existing && Date.now() - existing.at < (existing.failed ? RETRY_AFTER_MS : maxAgeMs)) {
    return existing
  }
  const names = new Map<string, string>()
  const load = async (): Promise<LarkChatNames> => {
    try {
      let page: Page | undefined
      for (let count = 0; count < MAX_MEMBER_PAGES; count += 1) {
        page = await listLarkChatMemberPage(client, chatId, page?.pageToken)
        page.items.forEach((m) => names.set(m.openId, m.name === m.openId ? '' : m.name))
        if (!page.hasMore || !page.pageToken) {
          break
        }
      }
    } catch {
      entry.failed = true
    }
    return names
  }
  const entry: CachedNames = { at: Date.now(), soFar: names, all: Promise.resolve().then(load) }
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

const pendingGroupChecks = new WeakMap<LarkChatClient, Map<string, Promise<boolean>>>()

export async function isFlatLarkGroup(
  client: LarkChatClient | undefined,
  chatId: string
): Promise<boolean> {
  if (!client) {
    return false
  }
  const pending = pendingGroupChecks.get(client) ?? new Map<string, Promise<boolean>>()
  const active = pending.get(chatId)
  if (active) {
    return active
  }
  const path = `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`
  const check = client
    .authedGet(path, NO_RETRY)
    .then((response) => {
      const data = asLarkRecord(response.data)
      return data?.chat_mode === 'group' && data.group_message_type === 'chat'
    })
    .finally(() => pending.delete(chatId))
  pending.set(chatId, check)
  pendingGroupChecks.set(client, pending)
  return check
}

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
