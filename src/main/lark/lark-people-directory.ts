// People an owner can invite to a Feishu/Lark app: seen senders plus the members of its chats.
import type { ConnectorLarkPerson } from '../../shared/connector-bot-lark-contract'
import type { LarkHostService } from './lark-host-service'
import type { LarkRestClient } from './lark-rest-client'

// One listing is up to 21 Lark calls, and the picker asks on every keystroke.
const CHAT_MEMBERS_TTL_MS = 60_000
const chatMembersByApp = new Map<string, { at: number; members: Promise<Map<string, string>> }>()

const CHAT_MEMBERS_FETCH_CONCURRENCY = 5

async function loadChatMembers(client: LarkRestClient): Promise<Map<string, string>> {
  const byId = new Map<string, string>()
  const chats = await client.listChats({ pageSize: 20 })
  for (let start = 0; start < chats.items.length; start += CHAT_MEMBERS_FETCH_CONCURRENCY) {
    const batch = chats.items.slice(start, start + CHAT_MEMBERS_FETCH_CONCURRENCY)
    const results = await Promise.all(
      batch.map((chat) => client.listChatMembers(chat.chatId, { pageSize: 100 }))
    )
    for (const members of results) {
      for (const member of members.items) {
        byId.set(member.openId, member.name)
      }
    }
  }
  return byId
}

function chatMembers(
  client: LarkRestClient,
  appId: string,
  now: number
): Promise<Map<string, string>> {
  const cached = chatMembersByApp.get(appId)
  if (cached && now - cached.at < CHAT_MEMBERS_TTL_MS) {
    return cached.members
  }
  // A failed listing is not kept: locally seen people still answer, and the next query retries.
  const members = loadChatMembers(client).catch(() => {
    chatMembersByApp.delete(appId)
    return new Map<string, string>()
  })
  chatMembersByApp.set(appId, { at: now, members })
  return members
}

export async function listLarkCandidatePeople(
  host: LarkHostService,
  appId: string,
  query: string,
  now: number = Date.now()
): Promise<ConnectorLarkPerson[]> {
  const byId = new Map<string, string>()
  for (const seen of host.stateStore.listSeenPeople(appId)) {
    byId.set(seen.openId, seen.name || seen.openId)
  }
  const client = host.getRestClient(appId)
  for (const [openId, name] of client ? await chatMembers(client, appId, now) : []) {
    byId.set(openId, name)
  }
  const needle = query.trim().toLowerCase()
  return [...byId.entries()]
    .map(([openId, name]) => ({ openId, name }))
    .filter(
      (p) =>
        !needle || p.name.toLowerCase().includes(needle) || p.openId.toLowerCase().includes(needle)
    )
}
