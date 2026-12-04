// `bots.chats.own`: each bot's own side chats as its row's line reads them, one read for every bot on
// the host (or the bots a notice named), so a folded row learns which panes are its chats without
// reading its chats tree.
import type { BotRowLineChat } from '../../shared/bots/bot-row-line'
import { buildBotChatBase, readBotChatInputs } from './bot-chat-tree-base'
import type { BotChatTreeHost } from './bot-chat-tree-host'
import { isBotOwnChat } from './bot-own-chat'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { readSessionParties } from '../runtime/orchestration/addressing/session-party-reader'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'

/** Open side chat labels and the last chat activity regardless of which rows are folded.
 *  Throws while the session records can't be read: which chats are whose is not known then. */
export async function readBotChatSidebarFacts(
  host: BotChatTreeHost,
  botIds?: readonly string[]
): Promise<{
  chats: Record<string, BotRowLineChat[]>
  lastChatActivityAt: Record<string, number>
}> {
  const chats: Record<string, BotRowLineChat[]> = {}
  const lastChatActivityAt: Record<string, number> = {}
  const store = await host.sessionRecords()
  if (!store) {
    throw new Error('runtime_unavailable')
  }
  const db = host.db()
  const named = botIds ? new Set(botIds) : null
  for (const bot of host.bots()) {
    if (named && !named.has(bot.id)) {
      continue
    }
    const inputs = readBotChatInputs(host, bot)
    const build = host.index
      ? host.index.base(bot, inputs)
      : buildBotChatBase(
          { db, backgroundRuns: host.backgroundRuns },
          store,
          inputs,
          store.listRecords()
        )
    const threads = new Set(inputs.links.map((link) => build.rootOf(link.sessionId)))
    let latest = 0
    const sides = [...build.chats.values()].flatMap((chat) => {
      if (!chat.empty) {
        latest = Math.max(latest, chat.lastActiveAt)
      }
      const record = store.getRecord(build.sessionOfChat.get(chat.chatId) ?? chat.chatId)
      return chat.origin === 'side' && !chat.closed && !threads.has(chat.chatId) && record
        ? [{ chat, record }]
        : []
    })
    lastChatActivityAt[bot.id] = latest
    if (sides.length === 0) {
      continue
    }
    // One party read for the bot's side chats, not two lookups for each.
    const root = createCanonicalOrcaSessionResolver(store)
    const parties = readSessionParties(
      db,
      sides.flatMap(({ record }) =>
        isOrcaSessionId(record.sessionId) ? [root(record.sessionId)] : []
      )
    )
    // The chats tree lists a Dispatch worker in the home as a side chat; the line counts it as a worker.
    const own = sides.flatMap(({ chat, record }) =>
      isBotOwnChat(record, parties, store) ? [chat] : []
    )
    if (own.length === 0) {
      continue
    }
    const tabs = await host.chatTabs(inputs.workspaceId).catch(() => [])
    const tabTitles = new Map(
      tabs.flatMap((tab) => (tab.title ? [[build.rootOf(tab.sessionId), tab.title] as const] : []))
    )
    chats[bot.id] = own.map((chat) => ({
      paneKey: chat.paneKey,
      title: tabTitles.get(chat.chatId) || chat.title
    }))
  }
  return { chats, lastChatActivityAt }
}
