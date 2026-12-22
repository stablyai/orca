// People and groups an owner can add to a Feishu/Lark app: seen senders, chat members, and joined groups.
import type {
  ConnectorLarkGroup,
  ConnectorLarkPeopleResult
} from '../../shared/connector-bot-lark-contract'
import type { LarkHostService } from './lark-host-service'
import type { LarkRestClient } from './lark-rest-client'

// One listing is up to ~25 Lark calls, and the picker asks on every keystroke.
const DIRECTORY_TTL_MS = 60_000
const MAX_CHAT_PAGES = 5
const CHAT_PAGE_SIZE = 100
const MAX_MEMBER_CHATS = 20

type CachedDirectory = {
  members: Map<string, string>
  groups: ConnectorLarkGroup[]
  complete: boolean
}

type LoadedDirectory = CachedDirectory & {
  hadMemberFailure: boolean
}

const directoryByApp = new Map<string, { at: number; directory: Promise<CachedDirectory> }>()

export function invalidateLarkDirectory(appId: string): void {
  directoryByApp.delete(appId)
}

async function loadDirectory(
  client: Pick<LarkRestClient, 'listChats' | 'listChatMembers'>
): Promise<LoadedDirectory> {
  const byMemberId = new Map<string, string>()
  const byChatId = new Map<string, ConnectorLarkGroup>()
  let pageToken: string | undefined
  let hasMore = false
  for (let page = 0; page < MAX_CHAT_PAGES; page += 1) {
    const res = await client.listChats({ pageSize: CHAT_PAGE_SIZE, pageToken })
    for (const chat of res.items) {
      byChatId.set(chat.chatId, { chatId: chat.chatId, name: chat.name || chat.chatId })
    }
    hasMore = res.hasMore
    if (!hasMore || !res.pageToken) {
      break
    }
    pageToken = res.pageToken
  }
  const groups = [...byChatId.values()]
  let complete = !hasMore && groups.length <= MAX_MEMBER_CHATS
  let hadMemberFailure = false
  for (const chat of groups.slice(0, MAX_MEMBER_CHATS)) {
    const members = await client.listChatMembers(chat.chatId, { pageSize: 100 }).catch(() => {
      complete = false
      hadMemberFailure = true
      return null
    })
    if (!members) {
      continue
    }
    if (members.hasMore) {
      complete = false
    }
    for (const member of members.items) {
      byMemberId.set(member.openId, member.name)
    }
  }
  return { members: byMemberId, groups, complete, hadMemberFailure }
}

function cachedDirectory(
  client: Pick<LarkRestClient, 'listChats' | 'listChatMembers'>,
  appId: string,
  now: number
): Promise<CachedDirectory> {
  const cached = directoryByApp.get(appId)
  if (cached && now - cached.at < DIRECTORY_TTL_MS) {
    return cached.directory
  }
  // A failed listing or failed member fetch is not kept: partial/seen results still answer, and the next query retries.
  const directory = loadDirectory(client).then(
    ({ hadMemberFailure, ...loaded }) => {
      if (hadMemberFailure && directoryByApp.get(appId)?.directory === directory) {
        directoryByApp.delete(appId)
      }
      return loaded
    },
    () => {
      if (directoryByApp.get(appId)?.directory === directory) {
        directoryByApp.delete(appId)
      }
      return { members: new Map<string, string>(), groups: [], complete: false }
    }
  )
  directoryByApp.set(appId, { at: now, directory })
  return directory
}

export async function listLarkCandidatePeople(
  host: {
    stateStore: Pick<LarkHostService['stateStore'], 'listSeenPeople'>
    getRestClient: (appId: string) => Pick<LarkRestClient, 'listChats' | 'listChatMembers'> | null
  },
  appId: string,
  query: string,
  now: number = Date.now()
): Promise<ConnectorLarkPeopleResult> {
  const byId = new Map<string, string>()
  for (const seen of host.stateStore.listSeenPeople(appId)) {
    byId.set(seen.openId, seen.name || seen.openId)
  }
  const client = host.getRestClient(appId)
  const dir = client ? await cachedDirectory(client, appId, now) : null
  for (const [openId, name] of dir?.members ?? []) {
    byId.set(openId, name)
  }
  const needle = query.trim().toLowerCase()
  const people = [...byId.entries()]
    .map(([openId, name]) => ({ openId, name }))
    .filter(
      (p) =>
        !needle || p.name.toLowerCase().includes(needle) || p.openId.toLowerCase().includes(needle)
    )
  const groups = (dir?.groups ?? []).filter(
    (g) =>
      !needle || g.name.toLowerCase().includes(needle) || g.chatId.toLowerCase().includes(needle)
  )
  return { people, groups, complete: dir?.complete ?? true }
}
