import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '../../../shared/bot-types'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import {
  clearedInto,
  type AgentSessionRecordReader
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  sessionTabPlaceCheck,
  type SessionTabPlace
} from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { BotHomeRecords, RecordWorkspaceChange } from '../workspaces/bot-home-records'
import { changedChatOrigins, setBotBaseChat } from '../automations/bot-chat-automation-origin'
import { botChatBaseChat, type BotChatBaseContext } from './bot-chat-tree-base'
import {
  botChatRecordShown,
  botChatTreeRecordShowsNew,
  indexBotChatTreeCreators,
  type BotChatTreeEntry
} from './bot-chat-tree-entry'

/** Incrementally adds newly created home sessions without re-walking historical Dispatches.
 *  Returns false when a session involves clear lineage, a chat collision, or a known creator. */
export function addBotChatTreeSessions(
  ctx: BotChatBaseContext,
  bot: Bot,
  entry: BotChatTreeEntry,
  reader: AgentSessionRecordReader,
  home: Pick<BotHomeRecords, 'stampOf'>,
  onPlaced?: (dispatchId: string) => void
): boolean {
  const origins = changedChatOrigins(ctx, entry.build, entry.addedSessions)
  let place: ((sessionId: string) => SessionTabPlace) | undefined
  for (const sessionId of entry.addedSessions) {
    const record = reader.getRecord(sessionId)
    if (
      !record ||
      entry.stamps.has(sessionId) ||
      !botOfHomeWorkspace([bot], record.location.workspaceId) ||
      clearedInto(record) !== null ||
      entry.build.rootOf(sessionId) !== sessionId
    ) {
      return false
    }
    const chat = botChatBaseChat(ctx, reader, bot, record, entry.build, origins)
    entry.stamps.set(sessionId, home.stampOf(reader, sessionId))
    entry.shown.set(sessionId, botChatRecordShown(record))
    entry.tabPlace.set(sessionId, (place ??= sessionTabPlaceCheck(reader))(sessionId))
    if (chat) {
      if (entry.build.chats.has(chat.chatId)) {
        return false
      }
      setBotBaseChat(entry.build, chat)
      entry.build.sessionOfChat.set(chat.chatId, sessionId)
      entry.chatOfRecord.set(sessionId, chat.chatId)
      if (chat.worker) {
        continue
      }
    }
    const paneKey = chatPaneKey(sessionId)
    entry.build.sessionByPaneKey.set(paneKey, sessionId)
    if (
      !entry.build.placement.addCreators(
        ctx.db,
        { orcaSessionIds: [sessionId], paneKeys: [paneKey] },
        onPlaced
      )
    ) {
      return false
    }
  }
  entry.addedSessions.clear()
  indexBotChatTreeCreators(entry)
  return true
}

/** Flushes queued home-session additions across cached bots so new Dispatches place immediately. */
export function flushBotChatTreeAddedSessions(
  ctx: BotChatBaseContext,
  entries: ReadonlyMap<string, BotChatTreeEntry>,
  bots: () => readonly Bot[],
  reader: AgentSessionRecordReader | null,
  home: Pick<BotHomeRecords, 'stampOf'>,
  onPlaced: (botId: string, dispatchId: string) => void
): Set<string> {
  const changed = new Set<string>()
  if (!reader) {
    return changed
  }
  let botById: Map<string, Bot> | undefined
  for (const [botId, entry] of entries) {
    if (entry.full || entry.addedSessions.size === 0) {
      continue
    }
    botById ??= new Map(bots().map((bot) => [bot.id, bot]))
    const bot = botById.get(botId)
    if (!bot) {
      entry.full = true
      continue
    }
    try {
      if (
        !addBotChatTreeSessions(ctx, bot, entry, reader, home, (dispatchId) => {
          changed.add(botId)
          onPlaced(botId, dispatchId)
        })
      ) {
        entry.full = true
      }
    } catch (error) {
      console.warn(`[bots] failed incremental session flush for ${botId}; marking full`, error)
      entry.full = true
    }
  }
  return changed
}

/** Routes committed record changes to incremental addition, dirty-session refresh, or full rebuild. */
export function markBotChatTreeRecordChanges(
  entries: ReadonlyMap<string, BotChatTreeEntry>,
  botOfHome: ReadonlyMap<string, string>,
  changes: readonly RecordWorkspaceChange[],
  lineageChanged: boolean,
  reader: AgentSessionRecordReader | null,
  home: Pick<BotHomeRecords, 'stampOf'>,
  touched: Set<string>
): void {
  for (const { sessionId, before, after } of changes) {
    for (const workspace of new Set([before, after])) {
      const botId = workspace === undefined ? undefined : botOfHome.get(workspace)
      const entry = botId ? entries.get(botId) : undefined
      if (!botId) {
        continue
      }
      if (entry && before !== after) {
        if (
          !lineageChanged &&
          !entry.full &&
          before === undefined &&
          !entry.stamps.has(sessionId)
        ) {
          entry.addedSessions.add(sessionId)
        } else {
          entry.full = true
        }
      } else if (entry?.addedSessions.has(sessionId)) {
        // Still pending addition; its fresh row will be read when added.
      } else if (entry && reader && !botChatTreeRecordShowsNew(entry, sessionId, reader, home)) {
        // A lease renewal or another write no chat row shows.
        continue
      } else {
        entry?.dirtySessions.add(sessionId)
      }
      touched.add(botId)
    }
  }
}

/** Dispatches were deleted, and these workers' rows: the bots to tell, each kept base among them
 *  marked to rebuild. Those are the bots they were part of, a bot whose chat was one's worker, and
 *  any never-read bot, which may have placed one. */
export function markBotChatTreeDispatchesRemoved(
  entries: ReadonlyMap<string, BotChatTreeEntry>,
  bots: readonly Bot[],
  dispatchIds: ReadonlySet<string>,
  workerSessionIds: ReadonlySet<string>
): Set<string> {
  const touched = new Set<string>()
  for (const { id } of bots) {
    const entry = entries.get(id)
    if (
      !entry ||
      entry.build.placement.losesTo(dispatchIds, workerSessionIds) ||
      [...workerSessionIds].some((sessionId) => entry.build.chats.has(sessionId))
    ) {
      touched.add(id)
      if (entry) {
        entry.full = true
      }
    }
  }
  return touched
}
