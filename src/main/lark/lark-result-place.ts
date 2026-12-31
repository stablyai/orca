// A Feishu/Lark group a bot's results may go to.
import { botLarkApps, botLarkServiceName, type Bot } from '#shared/bot-types'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  NoSuchLocalPlaceError,
  type LocalChatActionRuntime,
  type LocalResultPlace,
  type LocalResultPlaces
} from '../local-connectors/chat-actions'
import { resolveBotLarkClient, resolveLarkHost, type LarkActionHost } from './lark-action-context'
import { formatLarkChatRef, mapLarkActionError, parseLarkRef } from './lark-action-refs'
import { larkChatHasMember } from './lark-chat-members'

const MAX_GROUP_PAGES = 100
const LIST_TIME_LIMIT_MS = 10_000
// A chat id says no app, so the bot's own apps are searched for it.
const SHORT_CHAT_REF = /^(?:lark|feishu):(oc_\w+)$/i

/** The groups one of the bot's apps is in, a page at a time; throws, in words, when it can't list them all. */
async function* groupPages(
  host: LarkActionHost,
  bot: Bot,
  appId: string,
  /** For a list somebody waits for: no page later than this, and none asked for again. */
  deadline?: number
) {
  const resolved = await resolveBotLarkClient(host, bot, appId)
  if ('error' in resolved) {
    throw new Error(resolved.error.replace(' Nothing sent.', ''))
  }
  const { app, client } = resolved
  let pageToken: string | undefined
  for (let count = 0; count < MAX_GROUP_PAGES; count += 1) {
    const timeoutMs = deadline && deadline - Date.now()
    if (timeoutMs !== undefined && timeoutMs <= 0) {
      break
    }
    const limits = timeoutMs && { timeoutMs, maxRateLimitRetries: 0 }
    const page = await client.listChats({ pageSize: 100, pageToken, wholeOnly: true, ...limits })
    yield { app, client, groups: page.items }
    if (!page.hasMore || !page.pageToken) {
      return
    }
    pageToken = page.pageToken
  }
  throw new Error('There are too many to list.')
}

/** Every group the bot's apps are in; one app that can't list its own leaves the others' whole. */
export async function larkResultPlaces(
  runtime: LocalChatActionRuntime,
  bot: Bot
): Promise<LocalResultPlaces> {
  const deadline = Date.now() + LIST_TIME_LIMIT_MS
  const places: LocalResultPlaces['places'] = []
  const host = await resolveLarkHost(runtime)
  if (!host) {
    return { places, state: 'failed' }
  }
  let state: LocalResultPlaces['state'] = 'complete'
  const list = async (appId: string): Promise<true> => {
    for await (const { app, groups } of groupPages(host, bot, appId, deadline)) {
      for (const { chatId, name } of groups) {
        const workspace = app.tenantName || app.botName
        places.push({
          ref: formatLarkChatRef(appId, chatId),
          name: name.trim() || chatId,
          workspace
        })
      }
    }
    return true
  }
  await Promise.all(
    botLarkApps(bot).map(async ({ appId }) => {
      // Signing in has no limit of its own here, and must not cost the other apps their groups.
      if (!(await withTimeout(list(appId), deadline - Date.now(), false))) {
        state = 'failed'
      }
    })
  )
  return { places: [...places], state }
}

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
    for await (const { app, client, groups } of groupPages(host, bot, appId)) {
      for (const { chatId, name } of groups) {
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
      if (byId && groups.some(({ chatId }) => chatId === byId)) {
        return
      }
    }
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
