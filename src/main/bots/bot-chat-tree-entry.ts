// One bot's kept base in the chat-tree index, and how it changes in place: a record rewritten, a stamp
// check, the sessions and panes whose changes are this bot's.
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  sessionTabPlaceCheck,
  type SessionTabPlace
} from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { BotHomeRecords, RecordWorkspaceChange } from './bot-home-records'
import {
  botChatBaseChat,
  type BotChatBaseBuild,
  type BotChatBaseContext
} from './bot-chat-tree-base'

/** What of a record its chat row shows; a commit that leaves this as it was (a lease renewal, say)
 *  changes no chat. */
export function botChatRecordShown(record: AgentSessionConversationView): string {
  return JSON.stringify([
    record.botId ?? null,
    record.location.workspaceId,
    record.conversationName ?? null,
    record.conversationNameSource ?? null,
    record.conversationCommand ?? null,
    record.lastTurn ?? null,
    record.provider,
    record.providerHandleChain.length > 0,
    // An unturned chat lists by when its record last changed.
    record.lastTurn ? null : record.updatedAt
  ])
}

export type BotChatTreeEntry = {
  build: BotChatBaseBuild
  /** Each home record's frozen row at build, so a read can tell a commit it never heard of. */
  stamps: Map<string, object | undefined>
  /** What each home record's chat row shows, so a commit that changes none of it is no change. */
  shown: Map<string, string>
  /** Each home record's tab place, so a tab commit tells only the bots whose chats it moved: the
   *  sidebar lists only tabbed chats, so a tab sent to the background moves its chat too. */
  tabPlace: Map<string, SessionTabPlace>
  /** The chat each home record lists as, if any. */
  chatOfRecord: Map<string, string>
  /** Records changed in place since the build. */
  dirtySessions: Set<string>
  /** Chats joined, left, moved or were cleared: rebuild. */
  full: boolean
  creatorSessions: Set<string>
  creatorPanes: Set<string>
  worktrees: Set<string>
}

export function newBotChatTreeEntry(
  build: BotChatBaseBuild,
  records: readonly AgentSessionConversationView[],
  reader: AgentSessionRecordReader | null,
  home: Pick<BotHomeRecords, 'stampOf'>
): BotChatTreeEntry {
  const entry: BotChatTreeEntry = {
    build,
    stamps: new Map(
      records.map((record) => [
        record.sessionId,
        reader ? home.stampOf(reader, record.sessionId) : undefined
      ])
    ),
    shown: new Map(records.map((record) => [record.sessionId, botChatRecordShown(record)])),
    tabPlace: new Map(),
    chatOfRecord: new Map(
      [...build.sessionOfChat].map(([chatId, sessionId]) => [sessionId, chatId])
    ),
    dirtySessions: new Set(),
    full: false,
    creatorSessions: new Set(),
    creatorPanes: new Set(),
    worktrees: new Set()
  }
  if (reader) {
    const place = sessionTabPlaceCheck(reader)
    records.forEach((record) => entry.tabPlace.set(record.sessionId, place(record.sessionId)))
  }
  indexBotChatTreeCreators(entry)
  return entry
}

/** A tab commit: the kept bots whose home records' tabs closed, went to the background or reopened,
 *  those records marked to read again. Every kept bot from no reader. */
function botChatTreeTabsMoved(
  entries: ReadonlyMap<string, BotChatTreeEntry>,
  reader: AgentSessionRecordReader | null
): string[] {
  if (!reader) {
    return [...entries.keys()]
  }
  const place = sessionTabPlaceCheck(reader)
  return [...entries].flatMap(([botId, entry]) => {
    let moved = false
    for (const sessionId of entry.stamps.keys()) {
      const now = place(sessionId)
      if (entry.tabPlace.get(sessionId) !== now) {
        entry.tabPlace.set(sessionId, now)
        entry.dirtySessions.add(sessionId)
        moved = true
      }
    }
    return moved ? [botId] : []
  })
}

/** The kept bots a commit concerns before any home check. A tab commit names no session: only the
 *  bots whose kept chats' tabs closed, went to the background or reopened hear it. A deleted chat
 *  that worked for a bot (a worker in its own workspace, say) leaves that bot's list. */
export function botChatTreeCommitTouched(
  entries: ReadonlyMap<string, BotChatTreeEntry>,
  reader: AgentSessionRecordReader | null,
  changes: readonly RecordWorkspaceChange[],
  tabsChanged: boolean
): Set<string> {
  const touched = new Set(tabsChanged ? botChatTreeTabsMoved(entries, reader) : [])
  for (const { sessionId, after } of changes) {
    if (after !== undefined) {
      continue
    }
    for (const [botId, entry] of entries) {
      if (entry.creatorSessions.has(sessionId)) {
        touched.add(botId)
      }
    }
  }
  return touched
}

/** Marks affected entries dirty or full for committed session workspace/botId changes and returns touched bot ids. */
export function applyBotChatTreeRecordChanges(input: {
  entries: ReadonlyMap<string, BotChatTreeEntry>
  reader: AgentSessionRecordReader | null
  home: Pick<BotHomeRecords, 'stampOf'>
  botOfHome: ReadonlyMap<string, string>
  knownBotIds: ReadonlySet<string>
  changes: readonly RecordWorkspaceChange[]
  tabsChanged: boolean
}): Set<string> {
  const { entries, reader, home, botOfHome, knownBotIds, changes, tabsChanged } = input
  const touched = botChatTreeCommitTouched(entries, reader, changes, tabsChanged)
  for (const { sessionId, before, after, beforeBotId, afterBotId } of changes) {
    const candidateBotIds = new Set<string>()
    for (const workspace of new Set([before, after])) {
      const botId = workspace === undefined ? undefined : botOfHome.get(workspace)
      if (botId) {
        candidateBotIds.add(botId)
      }
    }
    for (const explicitBotId of [beforeBotId, afterBotId]) {
      if (explicitBotId && knownBotIds.has(explicitBotId)) {
        candidateBotIds.add(explicitBotId)
      }
    }
    for (const botId of candidateBotIds) {
      const entry = entries.get(botId)
      if (entry && (before !== after || beforeBotId !== afterBotId)) {
        entry.full = true
      } else if (entry && reader && !botChatTreeRecordShowsNew(entry, sessionId, reader, home)) {
        continue
      } else {
        entry?.dirtySessions.add(sessionId)
      }
      touched.add(botId)
    }
  }
  return touched
}

/** The sessions, panes and worktrees whose changes are this bot's, from its Dispatches as placed now. */
export function indexBotChatTreeCreators(entry: BotChatTreeEntry): void {
  const keys = entry.build.placement.creatorKeys()
  entry.creatorSessions = new Set(keys.sessions)
  entry.creatorPanes = new Set(keys.panes)
  entry.worktrees = new Set(entry.build.placement.worktreeIds())
}

/** Records changed in place: each one's chat again. False when one joined, left or moved lineage. */
export function refreshBotChatTreeSessions(
  ctx: BotChatBaseContext,
  bot: Bot,
  entry: BotChatTreeEntry,
  reader: AgentSessionRecordReader,
  home: Pick<BotHomeRecords, 'stampOf'>
): boolean {
  let place: ((sessionId: string) => SessionTabPlace) | undefined
  for (const sessionId of entry.dirtySessions) {
    const record = reader.getRecord(sessionId)
    if (!record) {
      return false
    }
    const before = entry.chatOfRecord.get(sessionId) ?? null
    const chat = botChatBaseChat(ctx, reader, bot, record, entry.build)
    // Became a chat, stopped being one, or lists under another root: the chats themselves changed.
    if ((chat?.chatId ?? null) !== before) {
      return false
    }
    if (chat) {
      entry.build.chats.set(chat.chatId, chat)
    }
    entry.stamps.set(sessionId, home.stampOf(reader, sessionId))
    entry.shown.set(sessionId, botChatRecordShown(record))
    entry.tabPlace.set(sessionId, (place ??= sessionTabPlaceCheck(reader))(sessionId))
  }
  entry.dirtySessions.clear()
  return true
}

/** A commit rewrote a home record: true when its chat row shows something new, else the index only
 *  takes the new row as read. */
export function botChatTreeRecordShowsNew(
  entry: BotChatTreeEntry,
  sessionId: string,
  reader: AgentSessionRecordReader,
  home: Pick<BotHomeRecords, 'stampOf'>
): boolean {
  const record = reader.getRecord(sessionId)
  if (!record || entry.dirtySessions.has(sessionId) || !entry.shown.has(sessionId)) {
    return true
  }
  if (botChatRecordShown(record) !== entry.shown.get(sessionId)) {
    return true
  }
  entry.stamps.set(sessionId, home.stampOf(reader, sessionId))
  return false
}

/** O(the bot's chats): a home record whose row is no longer the one the index read, unheard. */
export function botChatTreeStampsMissed(
  entry: BotChatTreeEntry,
  reader: AgentSessionRecordReader,
  home: Pick<BotHomeRecords, 'stampOf' | 'stamps'>
): boolean {
  if (!home.stamps(reader)) {
    return false
  }
  for (const [sessionId, stamp] of entry.stamps) {
    if (!entry.dirtySessions.has(sessionId) && home.stampOf(reader, sessionId) !== stamp) {
      return true
    }
  }
  return false
}
