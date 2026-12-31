// A Feishu/Lark group a bot's results may go to.
import { botLarkApps, botLarkServiceName, type Bot } from '#shared/bot-types'
import {
  NoSuchLocalPlaceError,
  type LocalChatActionRuntime,
  type LocalResultPlace
} from '../local-connectors/chat-actions'
import { resolveBotLarkClient, resolveLarkHost } from './lark-action-context'
import { formatLarkChatRef, mapLarkActionError, parseLarkRef } from './lark-action-refs'
import { larkChatHasMember } from './lark-chat-members'

const MAX_GROUP_PAGES = 100
// A chat id says no app, so the bot's own apps are searched for it.
const SHORT_CHAT_REF = /^(?:lark|feishu):(oc_\w+)$/i

/** The one group of that name, id or ref among all the bot is in; direct messages aren't listed. */
export async function larkResultPlace(
  runtime: LocalChatActionRuntime,
  bot: Bot,
  written: string
): Promise<LocalResultPlace> {
  const typed = written.trim()
  const dest = parseLarkRef(typed)
  const byId = dest?.kind === 'chat' ? dest.chatId : SHORT_CHAT_REF.exec(typed)?.[1]
  const host = await resolveLarkHost(runtime)
  if (!host || (dest && !byId)) {
    throw new Error(
      host
        ? `Results go to one Feishu / Lark group, by its name or ref, not "${written}".`
        : "Feishu / Lark isn't running on this computer. Try again in a moment."
    )
  }
  const names = [typed.toLowerCase(), typed.replace(/^#/, '').toLowerCase()]
  const found: LocalResultPlace[] = []
  let unlisted: string | undefined
  const search = async (appId: string) => {
    const resolved = await resolveBotLarkClient(host, bot, appId)
    if ('error' in resolved) {
      throw new Error(resolved.error.replace(' Nothing sent.', ''))
    }
    const { app, client } = resolved
    let pageToken: string | undefined
    for (let count = 0; count < MAX_GROUP_PAGES; count += 1) {
      const page = await client.listChats({ pageSize: 100, pageToken })
      for (const { chatId, name } of page.items) {
        if (byId ? chatId === byId : names.includes(name.trim().toLowerCase())) {
          found.push({
            ref: formatLarkChatRef(appId, chatId),
            label: `${name.trim()} (${botLarkServiceName(app)} group)`,
            // A person has another id in each app, so only this app's says who it is.
            hasPerson: async ({ workspaceId, userId }) =>
              workspaceId === appId && (await larkChatHasMember(client, chatId, userId))
          })
        }
      }
      if (
        !page.hasMore ||
        !page.pageToken ||
        (byId && page.items.some(({ chatId }) => chatId === byId))
      ) {
        return
      }
      pageToken = page.pageToken
    }
    throw new Error('There are too many to list.')
  }
  await Promise.all(
    botLarkApps(bot)
      .filter(({ appId }) => !dest || dest.appId === appId)
      .map(({ appId }) =>
        search(appId).catch((error: unknown) => {
          unlisted = mapLarkActionError(error, { verb: 'read', label: `"${written}"` }).message
        })
      )
  )
  const [place, another] = found
  if (place && !another && (byId || !unlisted)) {
    return place
  }
  if (!place && !unlisted) {
    throw new NoSuchLocalPlaceError(
      `This bot isn't in the Feishu / Lark group "${written}". Ask someone to add it there.`
    )
  }
  throw new Error(
    [
      unlisted
        ? `Orca couldn't look through all of this bot's Feishu / Lark groups for "${written}", so pass the group's ref. ${unlisted}`
        : `"${written}" is more than one Feishu / Lark group. Pass one of these refs:`,
      ...found.map(({ ref, label }) => `  ${ref}  ${label}`)
    ].join('\n')
  )
}
