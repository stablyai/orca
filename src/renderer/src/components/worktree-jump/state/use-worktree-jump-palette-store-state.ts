import { useWorkspaceStatusColumns } from '@/components/sidebar/workspace-status/presentation/use-workspace-board-statuses'
import { useMemo, useSyncExternalStore } from 'react'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useShallow } from '@/store/shallow'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store/index'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { readLiveRuntimePaneTitlesRecord } from '@/store/keyed-subscriptions/live-tab-title-store'
import type { AppState } from '@/store/types'
import { useRunnablePluginCommands } from '@/lib/plugins/commands/plugin-command-board-alias'
import { usePluginNewFiles } from '@/store/plugins/file-creation/plugin-new-files'
import type { PaletteSettingsState } from './palette-settings-load'
import type { SettingsNavSection } from '@/components/settings/navigation/settings-navigation-types'
import { withoutUnlistedSessionWorkspaces } from '@/store/terminals/hydration/unlisted-session-workspaces'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { dedupePaletteWorktrees } from '@/lib/workspace/search/palette-repo-resolution'
import {
  readHiddenVmCheckouts,
  subscribeHiddenVmCheckouts,
  withoutHiddenVmWorktreesByRepo
} from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import {
  selectPaletteIndexStatusSnapshot,
  selectPaletteStatusInputs
} from './worktree-jump-palette-status-inputs'
import { useNamedFolders } from '@/components/sidebar/worktree-list/listing/use-no-project-rows'
import { selectWorktreePaletteCacheInputs } from '@/components/cmd-j/worktree-palette-cache-inputs'
import { resolveQualifiedIndexedFolderWorkspace } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { useFoldersOnOffer } from '@/store/workspaces/catalog/folders-on-offer'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import {
  NO_ACTIVITY_STAMPS,
  withWorkspaceActivityStamps
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { Worktree } from '#shared/worktree/types'
import { appStoreActions } from '@/store/actions'

const NO_WORKTREES_BY_REPO: AppState['worktreesByRepo'] = {}
const NO_WORKSPACES: Worktree[] = []
const NO_UNIFIED_TABS: AppState['unifiedTabsByWorktree'] = {}
const NO_BROWSER_PAGES: AppState['browserPagesByWorkspace'] = {}
const NO_SETTINGS_SECTIONS: SettingsNavSection[] = []
const NO_OPEN_FILES: AppState['openFiles'] = []

export function useWorktreeJumpPaletteStoreState({
  visible,
  lingering,
  includesSettings,
  settingsState,
  paintReady
}: {
  visible: boolean
  lingering: boolean
  includesSettings: boolean
  settingsState: PaletteSettingsState
  /** False for the opening frame: result sources stay empty so the input paints first. */
  paintReady: boolean
}) {
  useUiLanguageRevision()
  const settingsStatus = Array.isArray(settingsState) ? ('ready' as const) : settingsState
  const settingsUnavailable = settingsStatus === 'failed' || settingsStatus === 'timed-out'
  const waitingForSettings = includesSettings && settingsStatus !== 'ready' && !settingsUnavailable
  // Retry keeps explicit fallback choices available while the default is still being ranked.
  const resultsReady = paintReady && (!waitingForSettings || settingsStatus === 'retrying')

  // Freeze age labels for one palette session; live status dots own their clock separately.
  // oxlint-disable-next-line react-hooks/exhaustive-deps, react/purity -- visibility intentionally starts a new session clock.
  const paletteNowMs = useMemo(() => Date.now(), [visible])
  const closeModal = appStoreActions.closeModal
  const openModal = appStoreActions.openModal
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const revealSidebarRow = appStoreActions.revealSidebarRow
  const storedWorktreesByRepo = useAppStore((state) => selectWorktreesByRepo(state))
  const hiddenVmCheckouts = useSyncExternalStore(subscribeHiddenVmCheckouts, readHiddenVmCheckouts)
  // Why: a VM create's checkout is not a workspace until the create adopts it.
  const worktreesByRepo = useMemo(
    () =>
      resultsReady
        ? withoutHiddenVmWorktreesByRepo(storedWorktreesByRepo, hiddenVmCheckouts)
        : NO_WORKTREES_BY_REPO,
    [storedWorktreesByRepo, hiddenVmCheckouts, resultsReady]
  )
  const folderWorkspaces = useNamedFolders(useFoldersOnOffer())
  const repos = useAppStoreKey('repos')
  const projectGroups = useAppStoreKey('projectGroups')
  const recordWorkspaces = useMemo(
    () =>
      resultsReady
        ? dedupePaletteWorktrees([
            ...withoutUnlistedSessionWorkspaces(Object.values(worktreesByRepo).flat(), (repoId) =>
              getIndexedReposById(repos, repoId)
            ),
            ...folderWorkspaces.map((folder) => {
              const result = resolveQualifiedIndexedFolderWorkspace(
                { folderWorkspaces, repos, projectGroups },
                folder.id
              )
              return getFolderWorkspaceWorktree(
                folder,
                result.kind === 'selected' && result.value.workspace === folder
                  ? result.value
                  : undefined
              )
            })
          ])
        : NO_WORKSPACES,
    [folderWorkspaces, projectGroups, repos, worktreesByRepo, resultsReady]
  )
  // Why gated: a closed palette must not rerender on every activity stamp.
  const worktreeActivityStamps = useAppStoreKey(
    'worktreeActivityStamps',
    (worktreeActivityStamps) => (resultsReady ? worktreeActivityStamps : NO_ACTIVITY_STAMPS)
  )
  const folderActivityStamps = useAppStoreKey('folderActivityStamps', (folderActivityStamps) =>
    resultsReady ? folderActivityStamps : NO_ACTIVITY_STAMPS
  )
  const workspaces = useMemo(
    () =>
      withWorkspaceActivityStamps(recordWorkspaces, {
        worktreeActivityStamps,
        folderActivityStamps
      }),
    [recordWorkspaces, worktreeActivityStamps, folderActivityStamps]
  )
  const { projects, setups: projectHostSetups } = useProjectHostSetupProjection()
  const detectedWorktreesByRepo = useAppStore((state) => selectDetectedWorktreesByRepo(state))
  const pendingWorktreeCreations = useAppStoreKey('pendingWorktreeCreations')
  const pluginCommands = useRunnablePluginCommands()
  const pluginNewFiles = usePluginNewFiles()
  const paletteStatusInputsActive = (visible || lingering) && resultsReady
  const { ptyIdsByTabId, terminalLayoutsByTabId, tabsByWorktree } = useAppStore(
    useShallow((state) => selectPaletteStatusInputs(state, paletteStatusInputsActive))
  )
  const { prCache, issueCache, hostedReviewCache } = useAppStore(
    useShallow((state) => selectWorktreePaletteCacheInputs(state, paletteStatusInputsActive))
  )
  const migrationUnsupportedByPtyId = useAppStoreKey('migrationUnsupportedByPtyId')
  const activeView = useAppStoreKey('activeView')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeWorkspaceExecutionHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const activeTabType = useAppStoreKey('activeTabType')
  const activeTabId = useAppStoreKey('activeTabId')
  const activeTabIdByWorktree = useAppStoreKey('activeTabIdByWorktree')
  const activeFileId = useAppStoreKey('activeFileId')
  const activeFileIdByWorktree = useAppStoreKey('activeFileIdByWorktree')
  const activeTabTypeByWorktree = useAppStoreKey('activeTabTypeByWorktree')
  const activeBrowserTabId = useAppStoreKey('activeBrowserTabId')
  const browserTabsByWorktree = useAppStoreKey('browserTabsByWorktree')
  const browserPagesByWorkspace = useAppStoreKey(
    'browserPagesByWorkspace',
    (browserPagesByWorkspace) => (resultsReady ? browserPagesByWorkspace : NO_BROWSER_PAGES)
  )
  const unifiedTabsByWorktree = useAppStoreKey('unifiedTabsByWorktree', (unifiedTabsByWorktree) =>
    resultsReady ? unifiedTabsByWorktree : NO_UNIFIED_TABS
  )
  const structuredChatSleptAtByPaneKey = useAppStoreKey('structuredChatSleptAtByPaneKey')
  const paletteIndexStatus = useMemo(
    () => selectPaletteIndexStatusSnapshot(useAppStore.getState(), paletteStatusInputsActive),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- these deps are the snapshot refresh policy.
    [paletteStatusInputsActive, tabsByWorktree, unifiedTabsByWorktree]
  )
  const {
    agentStatusByPaneKey,
    runtimePaneTitlesByTabId: baselineRuntimePaneTitlesByTabId,
    unreadTerminalTabs,
    unreadAgentCompletionPanes
  } = paletteIndexStatus
  const runtimePaneTitlesByTabId = useMemo(
    () =>
      paletteStatusInputsActive
        ? readLiveRuntimePaneTitlesRecord(baselineRuntimePaneTitlesByTabId)
        : baselineRuntimePaneTitlesByTabId,
    [paletteStatusInputsActive, baselineRuntimePaneTitlesByTabId]
  )
  const openFiles = useAppStoreKey('openFiles', (openFiles) =>
    resultsReady ? openFiles : NO_OPEN_FILES
  )
  const activeGroupIdByWorktree = useAppStoreKey('activeGroupIdByWorktree')
  const groupsByWorktree = useAppStoreKey('groupsByWorktree')
  const sleepingAgentSessionsByPaneKey = useAppStoreKey('sleepingAgentSessionsByPaneKey')
  const paneForegroundAgentByPaneKey = useAppStoreKey('paneForegroundAgentByPaneKey')
  const settings = useAppStoreKey('settings')
  const worktreeVisibilityDefaultsByHost = useAppStoreKey('worktreeVisibilityDefaultsByHost')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const sshStateByEnvironment = useAppStoreKey('sshStateByEnvironment')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const hideDefaultBranchWorkspace = useAppStoreKey('hideDefaultBranchWorkspace')
  const hideAutomationGeneratedWorkspaces = useAppStoreKey('hideAutomationGeneratedWorkspaces')
  const hideCliCreatedWorkspaces = useAppStoreKey('hideCliCreatedWorkspaces')
  const hideDetachedHeadWorkspaces = useAppStoreKey('hideDetachedHeadWorkspaces')
  const hideWorkspacesFromOtherDevices = useAppStoreKey('hideWorkspacesFromOtherDevices')
  const showSleepingWorkspaces = useAppStoreKey('showSleepingWorkspaces')
  const alwaysShowDefaultBranchWorkspace = useAppStoreKey('alwaysShowDefaultBranchWorkspace')
  const lastVisitedAtByWorktreeId = useAppStoreKey('lastVisitedAtByWorktreeId')
  const workspacePortScan = useAppStoreKey(
    'workspacePortScan',
    (workspacePortScan) => workspacePortScan?.result ?? null
  )
  const hideWorkspacesByStatus = useAppStoreKey('hideWorkspacesByStatus')
  const hiddenWorkspaceStatusIds = useAppStoreKey('hiddenWorkspaceStatusIds')
  const workspaceStatusFilter = useMemo(
    () => ({ hideWorkspacesByStatus, hiddenWorkspaceStatusIds }),
    [hideWorkspacesByStatus, hiddenWorkspaceStatusIds]
  )
  const statusColumns = useWorkspaceStatusColumns()
  const openNewBrowserTabInActiveWorkspace = appStoreActions.openNewBrowserTabInActiveWorkspace
  const openNewMarkdownInActiveWorkspace = appStoreActions.openNewMarkdownInActiveWorkspace
  const openNewTerminalTabInActiveWorkspace = appStoreActions.openNewTerminalTabInActiveWorkspace
  return {
    visible,
    resultsReady,
    paletteNowMs,
    closeModal,
    openModal,
    openSettingsPage,
    openSettingsTarget,
    recordFeatureInteraction,
    revealSidebarRow,
    worktreesByRepo,
    pendingVmRepoIds: hiddenVmCheckouts.repoIds,
    workspaces,
    repos,
    projectGroups,
    projects,
    projectHostSetups,
    detectedWorktreesByRepo,
    pendingWorktreeCreations,
    pluginCommands,
    pluginNewFiles,
    paletteStatusInputsActive,
    ptyIdsByTabId,
    terminalLayoutsByTabId,
    tabsByWorktree,
    prCache,
    issueCache,
    hostedReviewCache,
    migrationUnsupportedByPtyId,
    activeView,
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    activeTabType,
    activeTabId,
    activeTabIdByWorktree,
    activeFileId,
    activeFileIdByWorktree,
    activeTabTypeByWorktree,
    activeBrowserTabId,
    browserTabsByWorktree,
    browserPagesByWorkspace,
    unifiedTabsByWorktree,
    structuredChatSleptAtByPaneKey,
    agentStatusByPaneKey,
    runtimePaneTitlesByTabId,
    unreadTerminalTabs,
    unreadAgentCompletionPanes,
    openFiles,
    activeGroupIdByWorktree,
    groupsByWorktree,
    sleepingAgentSessionsByPaneKey,
    paneForegroundAgentByPaneKey,
    settings,
    worktreeVisibilityDefaultsByHost,
    sshTargetLabels,
    sshConnectionStates,
    sshStateByEnvironment,
    runtimeEnvironments,
    runtimeStatusByEnvironmentId,
    hideDefaultBranchWorkspace,
    hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces,
    workspaceStatusFilter,
    statusColumns,
    hideWorkspacesFromOtherDevices,
    showSleepingWorkspaces,
    alwaysShowDefaultBranchWorkspace,
    lastVisitedAtByWorktreeId,
    workspacePortScan,
    openNewBrowserTabInActiveWorkspace,
    openNewMarkdownInActiveWorkspace,
    openNewTerminalTabInActiveWorkspace,
    settingsSections: Array.isArray(settingsState) ? settingsState : NO_SETTINGS_SECTIONS,
    settingsStatus,
    includesSettings,
    waitingForSettings,
    settingsUnavailable,
    statusInputsLingering: lingering
  }
}

export type WorktreeJumpPaletteStoreState = ReturnType<typeof useWorktreeJumpPaletteStoreState>
