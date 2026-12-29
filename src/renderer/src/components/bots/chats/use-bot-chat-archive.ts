// This profile's archived bot chats, shared by every row and by other windows of the same profile.
import { useMemo, useState, useSyncExternalStore } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import {
  botChatArchiveOrEmpty,
  botChatAutoArchiveIdleMs,
  isBotChatArchived,
  isBotChatAutoArchive,
  withBotChatArchive,
  withBotChatRestored,
  type BotChatArchive,
  type BotChatAutoArchive,
  type BotChatAutoArchiveView
} from '#shared/bots/chat-tree/bot-chat-archive'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { createBotChatLocalPref } from './bot-chat-local-pref'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  folderWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { tabOfBotHost } from '../sidebar/use-bot-sidebar-older-chats'

function sameArchive(a: BotChatArchive, b: BotChatArchive): boolean {
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  return aKeys.length === bKeys.length && aKeys.every((key) => a[key] === b[key])
}

const archivePref = createBotChatLocalPref(
  'orca.bot-chat-archive.v1',
  botChatArchiveOrEmpty,
  sameArchive
)
const restoredPref = createBotChatLocalPref(
  'orca.bot-chat-archive-restored.v1',
  botChatArchiveOrEmpty,
  sameArchive
)
const autoArchivePref = createBotChatLocalPref<BotChatAutoArchive>(
  'orca.bot-chat-auto-archive.v1',
  (stored) => (isBotChatAutoArchive(stored) ? stored : 'off'),
  (a, b) => a === b
)

/** The archive map's identity changes only when a watermark does. */
export function useBotChatArchive(): BotChatArchive {
  return useSyncExternalStore(archivePref.subscribe, archivePref.current)
}

/** The idle window after which finished chats archive themselves, for every bot on this desktop. */
export function useBotChatAutoArchiveSetting(): BotChatAutoArchive {
  return useSyncExternalStore(autoArchivePref.subscribe, autoArchivePref.current)
}

export function setBotChatAutoArchiveSetting(value: BotChatAutoArchive): void {
  autoArchivePref.write(value)
}

// One minute clock for every list, running only while something with auto-archive on reads it.
const CLOCK_TICK_MS = 60_000
let clockNow = 0
let stopClock: (() => void) | null = null
const clockListeners = new Set<() => void>()

function subscribeClock(listener: () => void): () => void {
  clockListeners.add(listener)
  if (stopClock === null) {
    clockNow = Date.now()
    stopClock = installWindowVisibilityInterval({
      intervalMs: CLOCK_TICK_MS,
      run: () => {
        clockNow = Date.now()
        clockListeners.forEach((each) => each())
      }
    })
  }
  return () => {
    clockListeners.delete(listener)
    if (clockListeners.size === 0 && stopClock !== null) {
      stopClock()
      stopClock = null
    }
  }
}

const readClock = (): number => clockNow || Date.now()
const noSubscribe = (): (() => void) => () => {}
const noClock = (): number => 0

/** The chat in front of every split pane of the bot's home while it is the view, as session ids. A tab
 *  of unknown host counts as on screen; one stamped with another host never does. */
function useBotHomeOnScreenSessionIds(hostId: string, folderWorkspaceId: string): string[] {
  const homeKey = useMemo(() => folderWorkspaceKey(folderWorkspaceId), [folderWorkspaceId])
  return useAppStoreFields(
    [
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeView',
      'unifiedTabsByWorktree',
      'groupsByWorktree'
    ],
    useShallow((s) => {
      const activeKey = s.activeWorkspaceKey ?? s.activeWorktreeId
      if (!activeKey || s.activeView !== 'terminal' || physicalWorkspaceOf(activeKey) !== homeKey) {
        return []
      }
      const worktreeId = normalizeWorkspaceSessionKeyToWorkspaceId(activeKey)
      const tabs = s.unifiedTabsByWorktree[worktreeId] ?? []
      return (s.groupsByWorktree[worktreeId] ?? []).flatMap((group) => {
        const tab = tabs.find((each) => each.id === group.activeTabId)
        return tab && tabOfBotHost(tab, hostId) ? [tab.entityId] : []
      })
    })
  )
}

/** Auto-archive's view for one bot's lists; undefined while the setting is off. */
export function useBotChatAutoArchiveView(bot: {
  hostId: string
  folderWorkspaceId: string
}): BotChatAutoArchiveView | undefined {
  const idleMs = botChatAutoArchiveIdleMs(useBotChatAutoArchiveSetting())
  const on = idleMs > 0
  const now = useSyncExternalStore(on ? subscribeClock : noSubscribe, on ? readClock : noClock)
  const restored = useSyncExternalStore(restoredPref.subscribe, restoredPref.current)
  const onScreenSessionIds = useBotHomeOnScreenSessionIds(bot.hostId, bot.folderWorkspaceId)
  return useMemo(
    () => (on ? { idleMs, now, restored, onScreenSessionIds } : undefined),
    [on, idleMs, now, restored, onScreenSessionIds]
  )
}

export function setBotChatArchived(
  hostId: string,
  botId: string,
  chat: BotChatTreeChat,
  archived: boolean
): void {
  const base = archivePref.fresh()
  const next = withBotChatArchive(base, hostId, botId, chat, archived)
  // An archive that didn't save keeps the restore mark, so the chat stays where it was.
  if (next !== base && !archivePref.write(next)) {
    return
  }
  const restored = restoredPref.fresh()
  const nextRestored = withBotChatRestored(
    restored,
    hostId,
    botId,
    chat,
    archived ? null : Date.now()
  )
  if (nextRestored !== restored) {
    restoredPref.write(nextRestored)
  }
}

export type BotChatsScope = 'active' | 'archived'

/** The Chats tab's chosen list and the chats it shows. */
export function useBotChatArchiveScope(
  chats: readonly BotChatTreeChat[],
  bot: { hostId: string; id: string; folderWorkspaceId: string },
  /** A chat with a send still waiting to land stays in Active. */
  held: (chat: BotChatTreeChat) => boolean
): [BotChatsScope, (scope: BotChatsScope) => void, BotChatTreeChat[]] {
  const [scope, setScope] = useState<BotChatsScope>('active')
  const archive = useBotChatArchive()
  const auto = useBotChatAutoArchiveView(bot)
  const { hostId, id: botId } = bot
  const listed = useMemo(
    () =>
      chats.filter(
        (chat) =>
          (!held(chat) && isBotChatArchived(archive, hostId, botId, chat, auto)) ===
          (scope === 'archived')
      ),
    [chats, archive, auto, hostId, botId, scope, held]
  )
  return [scope, setScope, listed]
}
