// The sidebar's chat list, once, at the top of the bot's own page. Only while botChatsOnMain is on.
import { useMemo } from 'react'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotStatusWorkers } from '@/lib/bot-own-work'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import type { Bot } from '../../../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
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
  const bot = useBotForWorkspace(enabled ? workspaceId : null)
  const folderId = bot?.folderWorkspaceId ?? null
  const hostId = bot?.hostId ?? null
  const selectHome = useMemo(
    () => (state: Parameters<typeof selectFolderWorkspaceOnHost>[0]) =>
      folderId !== null && hostId !== null
        ? (selectFolderWorkspaceOnHost(state, folderId, hostId) ?? null)
        : null,
    [folderId, hostId]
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
  const offline = useBotHostOffline(bot.hostId)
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
    <div className="empty:hidden max-h-64 shrink-0 overflow-y-auto border-b border-border px-2 py-1 [-webkit-app-region:no-drag]">
      <BotSidebarList
        bot={bot}
        workspaces={workspaces}
        allWorkspaces={ordered}
        lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
        activeLine={activeLine}
        lineLive={lineLive}
        allowFold={false}
        onOpen={noop}
        onFrontRowShown={noop}
      />
    </div>
  )
}
