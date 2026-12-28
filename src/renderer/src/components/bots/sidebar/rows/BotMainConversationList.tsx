// The sidebar's chat list, once, at the top of the bot's own page. Only while botChatsOnMain is on.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotStatusWorkers } from '@/lib/bot-own-work'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import {
  getBotWindowPageShortcutHandler,
  subscribeBotWindowPageShortcutHandler,
  useBotEntryShortcutWorkersLifecycle,
  type BotWindowEntryWorkersHandler
} from '../../hosts/bot-window-scope'
import {
  getPublishedBotsReveal,
  setBotMainConversationListElement,
  subscribePublishedBotsReveal
} from '../bots-sidebar-reveal'
import { BotsRevealProvider } from '../bots-sidebar-reveal-context'
import { useBotLineLive, useLiveWorkspaceStatuses } from '../../work/use-bot-worker-statuses'
import { BotSidebarList } from './BotSidebarEntry'
import { useBotSidebarEntryWorkspaces } from './use-bot-sidebar-entry-workspaces'

const noop = (): void => {}

const homeFields = ['folderWorkspaces', 'repos', 'projectGroups'] as const

/** Chats that the sidebar is hiding, on the page you opened this bot into. */
export function BotMainConversationList({
  workspaceId
}: {
  workspaceId: string
}): React.JSX.Element | null {
  const enabled = useAppStoreKey('settings', (settings) => settings?.botChatsOnMain === true)
  const activeHost = useAppStoreKey('activeWorkspaceExecutionHostId')
  // Null is this computer. Dropping it makes the lookup take the first bot that shares the folder id.
  const hostId = activeHost ? activeHost : LOCAL_EXECUTION_HOST_ID
  const bot = useBotForWorkspace(enabled ? workspaceId : null, hostId)
  const folderId = bot?.folderWorkspaceId ?? null
  const homeHostId = bot?.hostId ?? null
  const selectHome = useMemo(
    () => (state: Parameters<typeof selectFolderWorkspaceOnHost>[0]) =>
      folderId !== null && homeHostId !== null
        ? (selectFolderWorkspaceOnHost(state, folderId, homeHostId) ?? null)
        : null,
    [folderId, homeHostId]
  )
  const home = useAppStoreFieldsWhen(bot !== null, homeFields, selectHome, null)
  if (!bot || !home) {
    return null
  }
  return <BotMainConversationListBody bot={bot} home={home} />
}

function BotMainConversationListBody({
  bot,
  home
}: {
  bot: Bot
  home: FolderWorkspace
}): React.JSX.Element | null {
  const setListElement = useCallback((element: HTMLDivElement | null) => {
    setBotMainConversationListElement(element)
  }, [])
  const reveal = useSyncExternalStore(
    subscribePublishedBotsReveal,
    getPublishedBotsReveal,
    getPublishedBotsReveal
  )
  const shortcutHandler = useSyncExternalStore(
    subscribeBotWindowPageShortcutHandler,
    getBotWindowPageShortcutHandler,
    getBotWindowPageShortcutHandler
  )
  const onShortcutWorkersChange = useMemo<BotWindowEntryWorkersHandler | undefined>(() => {
    if (!shortcutHandler) {
      return undefined
    }
    return (entryId, workers) => {
      shortcutHandler(entryId, workers, 'page')
    }
  }, [shortcutHandler])
  const offline = useBotHostOffline(bot.hostId)
  useBotEntryShortcutWorkersLifecycle(onShortcutWorkersChange, botSidebarEntryKey(bot), !offline)
  const { ordered, workspaces, lineageChildrenByParentIdentity, activeLine } =
    useBotSidebarEntryWorkspaces(bot, home)
  const statusWorkspaces = useBotStatusWorkers(bot, workspaces)
  const workspaceIds = useMemo(
    () => statusWorkspaces.map((worktree) => worktree.id),
    [statusWorkspaces]
  )
  const statuses = useLiveWorkspaceStatuses(workspaceIds)
  const lineLive = useBotLineLive(statuses)
  if (offline) {
    return null
  }
  return (
    <div
      ref={setListElement}
      className="bot-sidebar-scrollbar empty:hidden max-h-64 shrink-0 overflow-y-auto border-b border-border px-2 py-1 [-webkit-app-region:no-drag]"
    >
      <BotsRevealProvider value={reveal}>
        <BotSidebarList
          bot={bot}
          workspaces={workspaces}
          allWorkspaces={ordered}
          lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
          activeLine={activeLine}
          lineLive={lineLive}
          allowFold={false}
          revealEntry
          onOpen={noop}
          onFrontRowShown={noop}
          onShortcutWorkersChange={onShortcutWorkersChange}
        />
      </BotsRevealProvider>
    </div>
  )
}
