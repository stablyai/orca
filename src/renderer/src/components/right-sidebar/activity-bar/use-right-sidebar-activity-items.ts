import { useOriginalFolderProject } from '../folder-workspaces/use-original-folder-project'
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  useAppStoreFields,
  useAppStoreFieldsWhen,
  useAppStoreKey
} from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'
import { getVisibleRightSidebarActivityItems } from './right-sidebar-activity-visibility'
import {
  builtInTabNames,
  getPluginPanelActivityItems,
  withDistinctPluginPanelNames
} from '../plugin-panels/plugin-panel-activity-items'
import { getDefaultRightSidebarActivityItems } from './right-sidebar-default-activity-items'
import {
  getPortsPanelOwnerKey,
  portsPanelHostForOwnerKey,
  portsPanelReachesRemoteHost
} from '../ports/ports-panel-host'
import {
  collectInstalledPluginTabKeys,
  usePluginPanels,
  usePluginPanelsStore,
  type PluginPanelsFetchStatus
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import {
  selectRightSidebarOwnerWorktreeId,
  selectWorktreeCreationSurfaceShown
} from '@/lib/workspace/creation/worktree-creation-surface'
import {
  ACTIVE_CHECKS_STATUS_INPUT_KEYS,
  getActivePullRequestTabState,
  isSamePullRequestTabState
} from '../checks-panel/status/active-checks-status'
import { selectFolderPullRequestTabState } from '../checks-panel/status/folder-pull-request-tab-state'
import { useAppStoreWithHostStatusesWhen } from '@/store/slices/runtime-status/views/use-app-store-with-host-statuses'
import { resolvePullRequestTabIcon } from '../checks-panel/presentation/pull-request-state-icon'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { ActivityBarItem } from './activity-bar-buttons'
import { useBotForWorkspace, useBotGroupForWorkspace } from '../../bots/bot-workspace'
import { useFocusedChatWorkers } from '@/lib/focused-chat-workers'
import type { Bot } from '../../../../../shared/bot-types'
import { usePublishedBotsNeedsYou } from '../../bots/bot-needs-you-published'
import { useBotGroupMembers } from '../../bots/use-bot-group-members'
import { useCanViewTeammates } from '@/runtime/teammate-view/teammate-view-owner'

export type RightSidebarActivityItems = {
  visibleItems: ActivityBarItem[]
  activeFolderWorkspaceKey: string | null
  pluginSystemEnabled: boolean
  pluginFetchStatus: PluginPanelsFetchStatus
  installedPluginTabKeys: Set<string>
  isBotPage: boolean
}

/** Counts from the bot's reads (`useBotNow`), which only the loaded sidebar pays for. */
export type RightSidebarBotBadges = { needsYou: number; connectorsNeedingOwner: number }

const NO_BOT_BADGES: RightSidebarBotBadges = { needsYou: 0, connectorsNeedingOwner: 0 }

const OWNER_FIELDS = [
  'activeView',
  'activePendingCreationId',
  'pendingWorktreeCreations',
  'activeWorktreeId'
] as const
const selectOwnerWorktreeId = (s: Pick<AppState, (typeof OWNER_FIELDS)[number]>): string | null =>
  selectWorktreeCreationSurfaceShown(s) ? null : s.activeWorktreeId

/** The bot whose page the right sidebar shows; null while the sidebar is closed. */
export function useRightSidebarActivityBot(rightSidebarOpen: boolean): Bot | null {
  const ownerId = useAppStoreFields(OWNER_FIELDS, selectOwnerWorktreeId)
  const shownOwnerId = rightSidebarOpen ? ownerId : null
  const physicalOwnerId = shownOwnerId ? physicalWorkspaceOf(shownOwnerId) : null
  const isFolderWorkspace = parseWorkspaceKey(physicalOwnerId ?? '')?.type === 'folder'
  return useBotForWorkspace(isFolderWorkspace ? physicalOwnerId : null)
}

export function useRightSidebarActivityItems({
  rightSidebarOpen,
  bot,
  botBadges = NO_BOT_BADGES
}: {
  rightSidebarOpen: boolean
  bot: Bot | null
  botBadges?: RightSidebarBotBadges
}): RightSidebarActivityItems {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const explorerShortcut = useShortcutLabel('sidebar.explorer.toggle')
  const sourceControlShortcut = useShortcutLabel('sidebar.sourceControl.toggle')
  const checksShortcut = useShortcutLabel('sidebar.checks.toggle')
  const portsShortcut = useShortcutLabel('sidebar.ports.toggle')
  const creatingWorktree = useAppStore(selectWorktreeCreationSurfaceShown)
  const activeWorktreeId = useAppStore((s) =>
    rightSidebarOpen ? selectRightSidebarOwnerWorktreeId(s) : null
  )
  // Hide Git-only tabs for folder workspaces.
  const activeWorktree = useAppStore((s) =>
    activeWorktreeId ? (s.getKnownWorktreeById(activeWorktreeId) ?? null) : null
  )
  const activeRepo = useRepoById(activeWorktree?.repoId ?? null)
  const physicalActiveWorktreeId = activeWorktreeId ? physicalWorkspaceOf(activeWorktreeId) : null
  const activeWorkspaceScope = parseWorkspaceKey(physicalActiveWorktreeId ?? '')
  const isFolderWorkspace = activeWorkspaceScope?.type === 'folder'
  const hasMultiRepoGitMembers =
    Boolean(activeWorktree?.taskFolderRoot) &&
    (activeWorktree?.taskFolderMembers?.some((member) => member.kind === 'git') ?? false)
  const isFolder =
    isFolderWorkspace || (activeRepo ? isFolderRepo(activeRepo) && !hasMultiRepoGitMembers : false)
  const hasProjectOverview = !!useOriginalFolderProject(activeRepo, activeWorktree)
  const isBot = bot !== null
  const group = useBotGroupForWorkspace(isFolderWorkspace ? physicalActiveWorktreeId : null)
  const isGroupHome = group !== null
  const groupMembers = useBotGroupMembers(group)
  // A bot's first tab is Home: its badge counts Orca's asks and items in Needs you. A group's counts
  // its members' as their own tabs do, published by its open panel.
  const groupNeedsYou = usePublishedBotsNeedsYou(groupMembers)
  const needsYou = isGroupHome ? groupNeedsYou : botBadges.needsYou
  const showsHomeTab = isBot || isGroupHome
  const showsPeopleTab = useCanViewTeammates(bot)
  const connectorsNeedingOwner = botBadges.connectorsNeedingOwner
  // Creation shows neither the prior chat's workers nor polls for them.
  const hasChatWorkers =
    useFocusedChatWorkers(rightSidebarOpen && !isBot && !creatingWorktree).workers.length > 0 &&
    !creatingWorktree
  // Why the owner: a managed server's workspace names its server, not an SSH connection.
  const hasRemoteHost = useAppStore((s) =>
    portsPanelReachesRemoteHost(
      portsPanelHostForOwnerKey(getPortsPanelOwnerKey(s, activeWorktreeId))
    )
  )
  const pluginSystemEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.pluginSystemEnabled === true
  )
  const pluginPanels = usePluginPanels()
  const visiblePluginPanels = useMemo(
    () => (pluginSystemEnabled ? pluginPanels : []),
    [pluginPanels, pluginSystemEnabled]
  )
  const installedPlugins = usePluginPanelsStore((s) => s.plugins)
  const pluginFetchStatus = usePluginPanelsStore((s) => s.fetchStatus)
  const pluginPanelErrors = usePluginPanelsStore((s) => s.panelErrors)
  const installedPluginTabKeys = useMemo(
    () => collectInstalledPluginTabKeys(installedPlugins),
    [installedPlugins]
  )
  // The Pull request tab's icon and color follow the workspace card's PR glyph.
  const showsPullRequestTab = rightSidebarOpen && !creatingWorktree
  const repoPullRequestTab = useAppStoreFieldsWhen(
    showsPullRequestTab && !isFolderWorkspace,
    ACTIVE_CHECKS_STATUS_INPUT_KEYS,
    getActivePullRequestTabState,
    null
  )
  const folderPullRequestTab = useAppStoreWithHostStatusesWhen(
    showsPullRequestTab && isFolderWorkspace,
    selectFolderPullRequestTabState,
    null,
    isSamePullRequestTabState
  )
  const pullRequestTab = isFolderWorkspace ? folderPullRequestTab : repoPullRequestTab
  const pullRequestIcon = useMemo(() => resolvePullRequestTabIcon(pullRequestTab), [pullRequestTab])

  // A bot's page labels every tab (labeledTab): Home, Connectors, Chats, Files.
  const activityItems = useMemo<ActivityBarItem[]>(() => {
    const builtInItems = getDefaultRightSidebarActivityItems({
      t,
      explorerShortcut,
      sourceControlShortcut,
      checksShortcut,
      portsShortcut,
      isBot,
      showsHomeTab,
      needsYou,
      connectorsNeedingOwner,
      showsPeopleTab,
      pullRequestIcon
    })
    return [
      ...builtInItems,
      // Append plugin tabs to preserve built-in navigation positions. Checked against every built-in
      // label, not only the visible ones, so a plugin tab's name never depends on what is shown.
      ...getPluginPanelActivityItems(
        visiblePluginPanels,
        pluginPanelErrors,
        builtInTabNames(builtInItems, t)
      ).map((item) => ({
        ...item,
        labeledTab: isBot
      }))
    ]
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
  }, [
    checksShortcut,
    explorerShortcut,
    pluginPanelErrors,
    visiblePluginPanels,
    portsShortcut,
    sourceControlShortcut,
    isBot,
    showsHomeTab,
    needsYou,
    connectorsNeedingOwner,
    showsPeopleTab,
    pullRequestIcon,
    languageRevision,
    t
  ])

  // Why after visibility: only tabs on screen together need names a screen reader can tell apart.
  const visibleItems = useMemo(
    () =>
      withDistinctPluginPanelNames(
        getVisibleRightSidebarActivityItems(activityItems, {
          hasProjectOverview,
          isFolder,
          isFolderWorkspace,
          hasRemoteHost,
          isBot,
          isGroupHome,
          hasChatWorkers
        })
      ),
    [
      activityItems,
      hasProjectOverview,
      isFolder,
      isFolderWorkspace,
      hasRemoteHost,
      isBot,
      isGroupHome,
      hasChatWorkers
    ]
  )

  const activeFolderWorkspaceKey = isFolderWorkspace ? physicalActiveWorktreeId : null

  return {
    visibleItems,
    activeFolderWorkspaceKey,
    pluginSystemEnabled,
    pluginFetchStatus,
    installedPluginTabKeys,
    isBotPage: isBot
  }
}
