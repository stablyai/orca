// People and groups an owner can add to a Feishu/Lark app: seen senders, chat members, and joined groups.
import {
  larkAppOfKey,
  type ConnectorLarkGroup,
  type ConnectorLarkPerson,
  type ConnectorLarkPeopleResult
} from '#shared/connector-bot-lark-contract'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import type { LarkHostService } from './lark-host-service'
import { findLarkColleagues, type LarkColleagueClient } from './lark-colleague-search'
import { listLarkChatMemberPage, type LarkChatClient } from './lark-chat-members'
import type { LarkRestClient } from './lark-rest-client'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

type DirectoryClient = Pick<LarkRestClient, 'listChats'> & Omit<LarkChatClient, 'appId'>

// One listing is up to ~25 Lark calls, and the picker asks on every keystroke.
const DIRECTORY_TTL_MS = 60_000
const MAX_CHAT_PAGES = 5
const CHAT_PAGE_SIZE = 100
const MAX_MEMBER_CHATS = 20

type CachedDirectory = {
  members: Map<string, { name: string; appId?: string }>
  groups: ConnectorLarkGroup[]
  groupsComplete: boolean
  /** A chat page failed, so `groups` holds only the pages before it. */
  groupsCutShort: boolean
  complete: boolean
}

/** Member lists already read, by chat id; `since` is never later than the oldest read. */
type MemberReads = {
  since: number
  byChatId: Map<string, Awaited<ReturnType<typeof listLarkChatMemberPage>>>
}

type DirectoryEntry = {
  at: number
  directory: Promise<CachedDirectory>
  /** Set once a request failed: the next query loads again, and may reuse these. */
  retryWith?: MemberReads
}

const directoryByApp = new Map<string, DirectoryEntry>()

export function invalidateLarkDirectory(appId: string): void {
  directoryByApp.delete(appId)
}

async function loadDirectory(
  client: DirectoryClient,
  reads: MemberReads
): Promise<{ loaded: CachedDirectory; hadFailure: boolean }> {
  const byMemberId: CachedDirectory['members'] = new Map()
  const byChatId = new Map<string, ConnectorLarkGroup>()
  let pageToken: string | undefined
  let hasMore = false
  let groupsCutShort = false
  for (let page = 0; page < MAX_CHAT_PAGES; page += 1) {
    const res = await client
      .listChats({ pageSize: CHAT_PAGE_SIZE, pageToken })
      .catch((error: unknown) => {
        if (page === 0) {
          throw error
        }
        return null
      })
    if (!res) {
      groupsCutShort = true
      break
    }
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
  let hadFailure = groupsCutShort
  for (const chat of groups.slice(0, MAX_MEMBER_CHATS)) {
    // Reused only while the groups are cut short: names are then not trusted as unique (`nameUnsure`).
    const members =
      (groupsCutShort ? reads.byChatId.get(chat.chatId) : undefined) ??
      (await listLarkChatMemberPage(client, chat.chatId).catch(() => null))
    if (!members) {
      complete = false
      hadFailure = true
      continue
    }
    reads.byChatId.set(chat.chatId, members)
    if (members.hasMore) {
      complete = false
    }
    for (const { openId, ...member } of members.items) {
      byMemberId.set(openId, member)
    }
  }
  return {
    loaded: { members: byMemberId, groups, groupsComplete: !hasMore, groupsCutShort, complete },
    hadFailure
  }
}

function cachedDirectory(
  client: DirectoryClient,
  appId: string,
  now: number
): Promise<CachedDirectory> {
  const cached = directoryByApp.get(appId)
  if (cached && !cached.retryWith && now - cached.at < DIRECTORY_TTL_MS) {
    return cached.directory
  }
  const kept = cached?.retryWith
  const reads: MemberReads =
    kept && kept.byChatId.size > 0 && now - kept.since < DIRECTORY_TTL_MS
      ? kept
      : { since: now, byChatId: new Map() }
  const entry: DirectoryEntry = {
    at: now,
    directory: loadDirectory(client, reads).then(
      ({ loaded, hadFailure }) => {
        if (hadFailure) {
          entry.retryWith = reads
        }
        return loaded
      },
      () => {
        entry.retryWith = reads
        return {
          members: new Map(),
          groups: [],
          groupsComplete: false,
          groupsCutShort: true,
          complete: false
        }
      }
    )
  }
  directoryByApp.set(appId, entry)
  return entry.directory
}

/** `groupsComplete`: every group the bot is in was listed; `complete` also needs their members.
 *  `groupsCutShort`: a request failed before the rest of the groups were listed. */
export async function listLarkDirectory(
  host: {
    stateStore: Pick<LarkHostService['stateStore'], 'listSeenPeople'>
    getRestClient: (appId: string) => DirectoryClient | null
  },
  appId: string,
  ownApps: readonly { appId: string }[],
  query: string,
  now: number = Date.now()
): Promise<ConnectorLarkPeopleResult & { groupsComplete: boolean; groupsCutShort: boolean }> {
  // Never offered: a bot can't ask itself, through this app or another of its own.
  const { serverAddress } = larkAppOfKey(appId)
  const own = new Set(
    [appId, ...ownApps.map((app) => app.appId)]
      .map(larkAppOfKey)
      .filter((app) => app.serverAddress === serverAddress)
      .map((app) => app.appId)
  )
  const byId = new Map<string, Omit<ConnectorLarkPerson, 'openId'>>()
  for (const seen of host.stateStore.listSeenPeople(appId)) {
    byId.set(seen.openId, { name: seen.name || seen.openId })
  }
  const client = host.getRestClient(appId)
  const dir = client ? await cachedDirectory(client, appId, now) : null
  for (const [openId, { name, appId: ofApp }] of dir?.members ?? []) {
    if (!ofApp || !own.has(ofApp)) {
      byId.set(openId, {
        name: name || openId,
        ...(ofApp ? ({ app: true } satisfies AddedReplyField<ConnectorLarkPerson, 'app'>) : {})
      })
    }
  }
  const searchWords = toSearchWords(query)
  const matchesSearch = (text: string): boolean => {
    if (searchWords.length === 0) {
      return true
    }
    const folded = foldSearchText(text)
    return searchWords.every((word) => includesComposedSearchText(folded, word))
  }
  const people = [...byId.entries()]
    .map(([openId, found]) => ({ openId, ...found }))
    .filter((p) => matchesSearch(`${p.name} ${p.openId}`))
  // From every listed group, so a query that finds one of two namesakes still says so.
  const names = new Set<string>()
  const sharedNames = new Set<string>()
  for (const { name } of dir?.groups ?? []) {
    const key = name.trim()
    if (names.has(key)) {
      sharedNames.add(key)
    }
    names.add(key)
  }
  const groups = (dir?.groups ?? [])
    .filter((g) => matchesSearch(`${g.name} ${g.chatId}`))
    .map((g) =>
      sharedNames.has(g.name.trim())
        ? ({ ...g, nameShared: true } satisfies AddedReplyField<ConnectorLarkGroup, 'nameShared'>)
        : g
    )
  return {
    people,
    groups,
    groupsComplete: dir?.groupsComplete ?? false,
    groupsCutShort: dir?.groupsCutShort ?? false,
    complete: dir?.complete ?? false
  }
}

/** Who can ask's list: the directory above, and for a typed name whoever in the company has it. */
export async function listLarkCandidatePeople(
  host: {
    stateStore: Pick<LarkHostService['stateStore'], 'listSeenPeople'>
    getRestClient: (appId: string) => (DirectoryClient & LarkColleagueClient) | null
  },
  appId: string,
  ownApps: readonly { appId: string }[],
  query: string,
  now: number = Date.now()
): Promise<ConnectorLarkPeopleResult> {
  const typed = query.trim()
  const client = host.getRestClient(appId)
  const [{ people, groups, complete }, found] = await Promise.all([
    listLarkDirectory(host, appId, ownApps, query, now),
    client ? findLarkColleagues(client, appId, typed, now) : null
  ])
  const known = new Set(people.map((person) => person.openId))
  return {
    people: [...people, ...(found?.people ?? []).filter(({ openId }) => !known.has(openId))],
    groups,
    // Untyped, the list holds only who the bot knows, so it says to search by name.
    complete: complete && !found?.hasMore && !(found?.allowed && !typed),
    ...(found?.allowed !== undefined ? { findsColleagues: found.allowed } : {}),
    ...(found && !found.people ? { searchFailed: true as const } : {})
  }
}
