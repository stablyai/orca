// Everyone in one Feishu/Lark chat, people and bots, by the open_id this app sees: cached per chat.
import { BoundedMap } from '../../shared/collections/bounded-map'
import {
  asLarkRecord,
  asLarkString,
  isLarkTransientError,
  type LarkRawRecord
} from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'

const MAX_MEMBER_PAGES = 5
const MAX_CACHED_CHATS = 100
const RETRY_AFTER_MS = 60_000
const NO_RETRY = { maxRateLimitRetries: 0 }

export type LarkChatClient = Pick<LarkRestClient, 'appId' | 'authedGet' | 'listChatMembers'>

/** Names by open_id: empty for someone Feishu gave no name. */
export type LarkChatNames = ReadonlyMap<string, string>

type CachedNames = { at: number; failed?: boolean; names: Promise<LarkChatNames> }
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

export function loadLarkChatMembers(
  client: LarkChatClient,
  chatId: string,
  maxAgeMs = Infinity
): Promise<LarkChatNames> {
  const key = `${client.appId}:${chatId}`
  const existing = chatMembers.get(key)
  if (existing && Date.now() - existing.at < (existing.failed ? RETRY_AFTER_MS : maxAgeMs)) {
    return existing.names
  }
  const load = async (): Promise<LarkChatNames> => {
    const names = new Map<string, string>()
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
  const entry: CachedNames = { at: Date.now(), names: Promise.resolve().then(load) }
  chatMembers.set(key, entry)
  return entry.names
}

export function clearLarkChatMembers(appId?: string): void {
  for (const key of chatMembers.keys()) {
    if (!appId || key.startsWith(`${appId}:`)) {
      chatMembers.delete(key)
    }
  }
}
