// A Feishu/Lark group a bot's results may go to.
import { botLarkServiceName, type Bot } from '#shared/bot-types'
import type { LocalChatActionRuntime, LocalResultPlace } from '../local-connectors/chat-actions'
import { resolveBotLarkClient, resolveLarkHost } from './lark-action-context'
import { mapLarkActionError, parseLarkRef } from './lark-action-refs'
import { larkChatHasMember } from './lark-chat-members'
import { larkConversationExternalId } from './lark-message-text'
import { larkTriggerRef } from './lark-message-triggers'
import type { LarkChatSummary, LarkRestClient } from './lark-rest-client'

const MAX_GROUP_PAGES = 100
// A chat id says no app, so the bot's own apps are searched for it.
const SHORT_CHAT_REF = /^(?:lark|feishu):(oc_\w+)$/i

/** The group as Lark lists those the app is in, which leaves direct messages out. */
async function groupOf(
  client: Pick<LarkRestClient, 'listChats'>,
  chatId: string
): Promise<LarkChatSummary | undefined> {
  let pageToken: string | undefined
  for (let count = 0; count < MAX_GROUP_PAGES; count += 1) {
    const page = await client.listChats({ pageSize: 100, pageToken })
    const group = page.items.find((chat) => chat.chatId === chatId)
    if (group || !page.hasMore || !page.pageToken) {
      return group
    }
    pageToken = page.pageToken
  }
  return undefined
}

export async function larkResultPlace(
  runtime: LocalChatActionRuntime,
  bot: Bot,
  written: string
): Promise<LocalResultPlace> {
  const [, chatOnly] = SHORT_CHAT_REF.exec(written.trim()) ?? []
  // "#" looks among groups alone, so people of that name don't count.
  const named = chatOnly ?? written.trim()
  const groupsOnly = /^(?:lark:|#)/.test(named) ? named : `#${named}`
  const { value: ref } = await larkTriggerRef(runtime, bot, 'place', groupsOnly)
  const dest = parseLarkRef(ref)
  const host = await resolveLarkHost(runtime)
  if (!host || dest?.kind !== 'chat' || (chatOnly && dest.chatId !== chatOnly)) {
    throw new Error(`Results go to one Feishu / Lark group, by its name or ref, not "${written}".`)
  }
  const { appId, chatId } = dest
  const resolved = await resolveBotLarkClient(host, bot, appId)
  if ('error' in resolved) {
    throw new Error(resolved.error.replace(' Nothing sent.', ''))
  }
  const { app, client } = resolved
  const group = await groupOf(client, chatId).catch((error: unknown) => {
    throw new Error(mapLarkActionError(error, { verb: 'read', label: `"${written}"` }).message)
  })
  if (!group) {
    throw new Error(
      `This bot isn't in the Feishu / Lark group "${written}". Ask someone to add it there.`
    )
  }
  return {
    ref,
    label: `${group.name} (${botLarkServiceName(app)} group)`,
    conversation: { source: 'lark', externalId: larkConversationExternalId(appId, chatId) },
    // A person has another id in each app, so only this app's says who it is.
    hasPerson: async ({ workspaceId, userId }) =>
      workspaceId === appId && (await larkChatHasMember(client, chatId, userId))
  }
}
