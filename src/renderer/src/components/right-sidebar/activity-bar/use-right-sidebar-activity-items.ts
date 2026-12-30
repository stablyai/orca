import { useOriginalFolderProject } from '../folder-workspaces/use-original-folder-project'
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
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
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import {
  selectRightSidebarOwnerWorktreeId,
  selectPendingCreationShown
} from '@/lib/workspace/creation/worktree-creation-surface'
import { getActiveChecksStatus } from '../checks-panel/status/active-checks-status'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { ActivityBarItem } from './activity-bar-buttons'
import { activityItemStatus } from './activity-bar-item-names'
import { useBotForWorkspace, useBotGroupForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useFocusedChatWorkers } from '@/lib/focused-chat-workers'
import type { Bot } from '../../../../../shared/bot-types'
import { usePublishedBotsNeedsYou } from '../../bots/needs-you/bot-needs-you-published'
import { useBotGroupMembers } from '../../bots/groups/use-bot-group-members'
import { useCanViewTeammates } from '@/runtime/teammate-view/teammate-view-owner'
import {
  useRightSidebarProjectBotContext,
  type RightSidebarProjectBotContext
} from './use-right-sidebar-project-bot'

export type RightSidebarActivityItems = {
  visibleItems: ActivityBarItem[]
  activeFolderWorkspaceKey: string | null
  pluginSystemEnabled: boolean
  pluginFetchStatus: PluginPanelsFetchStatus
  installedPluginTabKeys: Set<string>
  /** Bot pages and group homes lead with Home and arrange from the bot-page order. */
  showsHomeTab: boolean
  isGroupHome: boolean
  groupMembers: readonly Bot[]
}

/** Counts from the bot's reads (`useBotNow`), which only the loaded sidebar pays for. */
export type RightSidebarBotBadges = { needsYou: number; connectorsNeedingOwner: number }

const NO_BOT_BADGES: RightSidebarBotBadges = { needsYou: 0, connectorsNeedingOwner: 0 }

const OWNER_FIELDS = [
  'activeView',
  'activePendingCreationId',
  'pendingWorktreeCreations',
  'startPages',
  'activeWorktreeId'
] as const
const selectOwnerWorktreeId = (s: Pick<AppState, (typeof OWNER_FIELDS)[number]>): string | null =>
  selectPendingCreationShown(s) ? null : s.activeWorktreeId

/** The bot whose page the right sidebar shows; null while the sidebar is closed. */
export function useRightSidebarActivityBot(rightSidebarOpen: boolean): Bot | null {
  const ownerId = useAppStoreFields(OWNER_FIELDS, selectOwnerWorktreeId)
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId') ?? undefined
  return useBotForWorkspace(rightSidebarOpen ? ownerId : null, hostId)
}

function resolveProjectBotSidebarFlags(
  isBot: boolean,
  projectBotContext: ReturnType<typeof useRightSidebarProjectBotContext>
): {
  isProjectBotPage: boolean
  isProjectBotHome: boolean
  projectBotTargetIsGit: boolean
  hasProjectBot: boolean
  portsOwnerWorktreeId: string | null
  portsOwnerHostId: ExecutionHostId | null
} {
  const isProjectBotPage = isBot && projectBotContext?.mode === 'bot-home'
  const targetWorktree = isProjectBotPage ? projectBotContext.targetWorktree : null
  const targetRepo = isProjectBotPage ? projectBotContext.targetRepo : null
  const isProjectBotHome = Boolean(targetWorktree && targetRepo)
  return {
    isProjectBotPage,
    isProjectBotHome,
    projectBotTargetIsGit: Boolean(isProjectBotHome && targetRepo && !isFolderRepo(targetRepo)),
    hasProjectBot: !isBot && projectBotContext?.mode === 'project-worktree',
    portsOwnerWorktreeId: isProjectBotHome ? (targetWorktree?.id ?? null) : null,
    portsOwnerHostId:
      isProjectBotHome && targetWorktree
        ? getWorktreeExecutionHostId(targetWorktree, targetRepo ?? undefined)
        : null
  }
}

export function useRightSidebarActivityItems({
  rightSidebarOpen,
  bot,
  botBadges = NO_BOT_BADGES,
  projectBotContext: providedProjectBotContext
}: {
  rightSidebarOpen: boolean
  bot: Bot | null
  botBadges?: RightSidebarBotBadges
  projectBotContext?: RightSidebarProjectBotContext | null
}): RightSidebarActivityItems {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const explorerShortcut = useOptionalShortcutLabel('sidebar.explorer.toggle') ?? ''
  const sourceControlShortcut = useOptionalShortcutLabel('sidebar.sourceControl.toggle') ?? ''
  const checksShortcut = useOptionalShortcutLabel('sidebar.checks.toggle') ?? ''
  const portsShortcut = useOptionalShortcutLabel('sidebar.ports.toggle') ?? ''
  const creatingWorktree = useAppStore(selectPendingCreationShown)
  const resolvedProjectBotContext = useRightSidebarProjectBotContext(
    rightSidebarOpen && providedProjectBotContext === undefined
  )
  const projectBotContext =
    providedProjectBotContext !== undefined ? providedProjectBotContext : resolvedProjectBotContext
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
  const {
    isProjectBotPage,
    isProjectBotHome,
    projectBotTargetIsGit,
    hasProjectBot,
    portsOwnerWorktreeId: projectBotPortsWorktreeId,
    portsOwnerHostId
  } = resolveProjectBotSidebarFlags(isBot, projectBotContext)
  const group = useBotGroupForWorkspace(isFolderWorkspace ? physicalActiveWorktreeId : null)
  const isGroupHome = group !== null
  const groupMembers = useBotGroupMembers(group)
  // A bot's first tab is Home: its badge counts Orca's asks and items in Needs you. A group's counts
  // its members' as their own tabs do, even while a plugin replaces Home.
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
  const portsOwnerWorktreeId = projectBotPortsWorktreeId ?? activeWorktreeId
  const hasRemoteHost = useAppStore((s) =>
    portsPanelReachesRemoteHost(
      portsPanelHostForOwnerKey(getPortsPanelOwnerKey(s, portsOwnerWorktreeId, portsOwnerHostId))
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
  // Why here: the checks tab announces this status, so a plugin tab's name is judged against it.
  const checksStatus = useAppStore((s) =>
    s.rightSidebarOpen && !creatingWorktree ? getActiveChecksStatus(s) : null
  )

  // A bot's page labels every tab (labeledTab): Home, Connectors, Chats, Files.
  const activityItems = useMemo<ActivityBarItem[]>(() => {
    const builtInItems = getDefaultRightSidebarActivityItems({
      t,
      explorerShortcut,
      sourceControlShortcut,
      checksShortcut,
      portsShortcut,
      isBot,
      isProjectBot: isProjectBotHome,
      hasProjectBot,
      showsHomeTab,
      needsYou,
      connectorsNeedingOwner,
      showsPeopleTab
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
        labeledTab: showsHomeTab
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
    isProjectBotHome,
    hasProjectBot,
    showsHomeTab,
    needsYou,
    connectorsNeedingOwner,
    showsPeopleTab,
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
          isProjectBotPage,
          isProjectBotHome,
          projectBotTargetIsGit,
          hasProjectBot,
          isGroupHome,
          hasChatWorkers
        }),
        (item) => activityItemStatus(item, checksStatus)
      ),
    [
      activityItems,
      hasProjectOverview,
      isFolder,
      isFolderWorkspace,
      hasRemoteHost,
      isBot,
      isProjectBotPage,
      isProjectBotHome,
      projectBotTargetIsGit,
      hasProjectBot,
      isGroupHome,
      hasChatWorkers,
      checksStatus
    ]
  )

  const activeFolderWorkspaceKey = isFolderWorkspace ? physicalActiveWorktreeId : null

  return {
    visibleItems,
    activeFolderWorkspaceKey,
    pluginSystemEnabled,
    pluginFetchStatus,
    installedPluginTabKeys,
    showsHomeTab,
    isGroupHome,
    groupMembers
  }
}
