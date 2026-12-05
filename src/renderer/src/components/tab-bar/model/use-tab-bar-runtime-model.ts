import { shallow } from 'zustand/shallow'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../../../store/index'
import { buildStatusMap } from '../../../../../shared/git/status/git-path-decoration'
import '@/lib/workspace/ownership/connection-context'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { isNativeChatTranscriptLocalReadable } from '../../../../../shared/native-chat/transcript/messages/native-chat-transcript-readability'
import {
  getKnownExecutionHostIdForWorktree,
  runtimeEnvironmentIdOrLocalUnlessTwin
} from '@/lib/workspace/ownership/worktree-runtime-owner'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getWindowsTerminalCapabilityOwnerKey,
  useWindowsTerminalCapabilities
} from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import {
  isReturningToHeldWindowsTerminalCapabilities,
  holdWindowsTerminalCapabilitiesForReleasedStrip,
  takeWindowsTerminalCapabilityHold
} from '@/runtime/hosts/capabilities/windows-terminal-capability-holds'
import type { WindowsTerminalCapabilities } from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import { shouldShowMobileEmulatorTabIntro } from '../../emulator-pane/tab-intro/mobile-emulator-tab-intro-visibility'
import { selectTabBarAgentProjections } from './tab-agent-types-by-tab-id'
import type { TabBarAgentProjections } from './tab-agent-types-by-tab-id'
import { shouldShowWindowsShellMenu } from '../create-menu/windows-shell-menu-visibility'
import { createUnifiedTabLookup } from './tab-bar-item-model'
import { getClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { GitFileStatus } from '../../../../../shared/git/status/git-status-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'
import type { TabPinOptions } from '@/store/slices/tabs/tabs-slice-contract'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { createTabGroupItemSelectors } from '../../tab-group/workspace-model/useTabGroupItemProjections'

const isWindows = navigator.userAgent.includes('Windows')
export const isMacOs = navigator.userAgent.includes('Mac')
type AppStoreState = ReturnType<typeof useAppStore.getState>
type GitStatusEntries = AppStoreState['gitStatusByWorktree'][string]
const EMPTY_GIT_STATUS_ENTRIES: GitStatusEntries = []
const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_PROJECTS: AppStoreState['projects'] = []
const EMPTY_REPOS: AppStoreState['repos'] = []
const EMPTY_WORKTREES_BY_REPO: AppStoreState['worktreesByRepo'] = {}

export function getProjectRuntimeShellMenuMode(
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
): 'host' | 'wsl' | null {
  if (!projectRuntime) {
    return null
  }
  if (projectRuntime.status === 'repair-required') {
    return 'wsl'
  }
  return projectRuntime.runtime.kind === 'wsl' ? 'wsl' : 'host'
}

export function resolveWindowsPowerShellImplementationSetting(settings: GlobalSettings | null) {
  return settings?.terminalWindowsPowerShellImplementation ?? 'auto'
}

export type TabBarRuntimeModel = {
  generatedTabTitlesEnabled: boolean
  mobileEmulatorEnabled: boolean
  showMobileEmulatorIntroCallout: boolean
  unifiedTabs: readonly Tab[]
  pinTab: (tabId: string, opts?: TabPinOptions) => void
  unpinTab: (tabId: string, opts?: TabPinOptions) => void
  defaultWindowsShell: string
  defaultWindowsPowerShellImplementation: ReturnType<
    typeof resolveWindowsPowerShellImplementationSetting
  >
  windowsTerminalCapabilities: WindowsTerminalCapabilities
  showWindowsShellMenu: boolean
  projectRuntimeShellMenuMode: ReturnType<typeof getProjectRuntimeShellMenuMode>
  resolvedGroupId: string
  statusByRelativePath: Map<string, GitFileStatus>
  unifiedTabByVisibleId: Map<string, Tab>
  workspaceHasSimulatorTab: boolean
  toggleTabViewMode: (tabId: string) => void
  nativeChatTranscriptIsLocalReadable: boolean
  managedBrowserCreationEnabled: boolean
  mobileEmulatorCreationEnabled: boolean
} & TabBarAgentProjections

export function useTabBarRuntimeModel({
  worktreeId,
  groupId
}: {
  worktreeId: string
  groupId?: string
}): TabBarRuntimeModel {
  const generatedTabTitlesEnabled = useAppStore((s) => s.settings?.tabAutoGenerateTitle === true)
  const mobileEmulatorEnabled = useAppStore((s) => s.settings?.mobileEmulatorEnabled !== false)
  const persistedUIReady = useAppStore((s) => s.persistedUIReady)
  const mobileEmulatorTabIntroDismissed = useAppStore((s) => s.mobileEmulatorTabIntroDismissed)
  const showMobileEmulatorIntroCallout = shouldShowMobileEmulatorTabIntro({
    persistedUIReady,
    mobileEmulatorTabIntroDismissed,
    mobileEmulatorEnabled,
    isMacOs
  })
  const gitStatusEntries = useAppStore((s) => {
    const entries = s.gitStatusByWorktree[worktreeId] ?? EMPTY_GIT_STATUS_ENTRIES
    if (entries.length === 0) {
      return entries
    }
    const hostId = getKnownExecutionHostIdForWorktree(s, worktreeId)
    const repo =
      hostId && findIndexedRepoOwnerForHost(s.repos, getRepoIdFromWorktreeId(worktreeId), hostId)
    return repo && isFolderRepo(repo) ? EMPTY_GIT_STATUS_ENTRIES : entries
  })
  const activeGroupIdForWorktree = useAppStore((s) => s.activeGroupIdByWorktree[worktreeId])
  const resolvedGroupId = groupId ?? activeGroupIdForWorktree ?? worktreeId
  // Floating strips share the group index with their header projections on every tab publication.
  const selectFloatingGroupTabs = useMemo(
    () =>
      isFloatingWorkspaceId(worktreeId)
        ? createTabGroupItemSelectors(worktreeId, resolvedGroupId).selectGroupTabs
        : null,
    [resolvedGroupId, worktreeId]
  )
  const unifiedTabs = useAppStore((s) =>
    selectFloatingGroupTabs
      ? selectFloatingGroupTabs(s)
      : (s.unifiedTabsByWorktree[worktreeId] ?? EMPTY_UNIFIED_TABS)
  )
  const pinTab = useAppStore((s) => s.pinTab)
  const unpinTab = useAppStore((s) => s.unpinTab)
  const defaultWindowsShell = useAppStore(
    (s) => s.settings?.terminalWindowsShell ?? 'powershell.exe'
  )
  const defaultWindowsPowerShellImplementation = useAppStore((s) =>
    resolveWindowsPowerShellImplementationSetting(s.settings)
  )
  // Why: use the worktree's owning host so offered Windows shells match the host that actually runs the terminal.
  const activeRuntimeEnvironmentId = useAppStore((s) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(s, worktreeId)
  )
  // Why: retained tab strips rerun selectors on every store write; reuse canonical indexes, don't flatten both slices here.
  const worktreeConnectionId = useAppStore(
    (s) => getConnectionIdFromState(s, worktreeId)?.trim() || null
  )
  const worktreeRemotePlatform = useAppStore((s) => {
    if (!worktreeConnectionId) {
      return null
    }
    return s.sshConnectionStates.get(worktreeConnectionId)?.remotePlatform ?? null
  })
  const isWebClient = (globalThis as { __ORCA_WEB_CLIENT__?: boolean }).__ORCA_WEB_CLIENT__ === true
  const windowsTerminalCapabilityOwnerKey = getWindowsTerminalCapabilityOwnerKey(
    activeRuntimeEnvironmentId,
    worktreeConnectionId
  )
  const runtimeTarget = useMemo(
    () => runtimeTargetForOwnerEnvironment(activeRuntimeEnvironmentId),
    [activeRuntimeEnvironmentId]
  )
  const shouldProbeWindowsShellCapabilities =
    isWindows ||
    Boolean(activeRuntimeEnvironmentId?.trim()) ||
    isWebClient ||
    Boolean(worktreeConnectionId)
  const [returningStrip] = useState(
    // A different host on return (e.g. host-qualified activation) takes the normal TTL load.
    () =>
      groupId !== undefined &&
      isReturningToHeldWindowsTerminalCapabilities(
        worktreeId,
        groupId,
        windowsTerminalCapabilityOwnerKey
      )
  )
  useEffect(() => {
    if (!groupId) {
      return
    }
    // Runs after every dependency change too, so a hold the previous cleanup left for a still-mounted strip is dropped here.
    takeWindowsTerminalCapabilityHold(worktreeId, groupId)
    if (!shouldProbeWindowsShellCapabilities) {
      return
    }
    return () => {
      // Unmounting with the group still open means its workspace released the layout; keep the answer for the return.
      holdWindowsTerminalCapabilitiesForReleasedStrip(
        worktreeId,
        groupId,
        windowsTerminalCapabilityOwnerKey
      )
    }
  }, [groupId, worktreeId, shouldProbeWindowsShellCapabilities, windowsTerminalCapabilityOwnerKey])
  const windowsTerminalCapabilities = useWindowsTerminalCapabilities(
    shouldProbeWindowsShellCapabilities,
    false,
    windowsTerminalCapabilityOwnerKey,
    runtimeTarget,
    worktreeConnectionId,
    returningStrip
  )
  const shellMenuHostPlatform = worktreeConnectionId
    ? (worktreeRemotePlatform ?? windowsTerminalCapabilities.hostPlatform)
    : windowsTerminalCapabilities.hostPlatform
  const showWindowsShellMenu = shouldShowWindowsShellMenu({
    activeRuntimeEnvironmentId,
    hostPlatform: shellMenuHostPlatform,
    isWindowsClient: isWindows,
    worktreeHasRemoteConnection: Boolean(worktreeConnectionId)
  })
  // Subscribe to project/worktree maps only for the local shell menu; their routine writes otherwise repaint every retained strip.
  const needsLocalProjectRuntime =
    showWindowsShellMenu && !activeRuntimeEnvironmentId?.trim() && !worktreeConnectionId
  const settings = useAppStore((s) => (needsLocalProjectRuntime ? s.settings : null))
  const projects = useAppStore((s) => (needsLocalProjectRuntime ? s.projects : EMPTY_PROJECTS))
  const repos = useAppStore((s) => (needsLocalProjectRuntime ? s.repos : EMPTY_REPOS))
  const worktreesByRepo = useAppStore((s) =>
    needsLocalProjectRuntime ? selectWorktreesByRepo(s) : EMPTY_WORKTREES_BY_REPO
  )
  // Gated like the maps above: every retained strip would otherwise re-render on each workspace switch.
  const activeRepoId = useAppStore((s) => (needsLocalProjectRuntime ? s.activeRepoId : null))
  const activeWorktreeId = useAppStore((s) =>
    needsLocalProjectRuntime ? s.activeWorktreeId : null
  )
  const localProjectRuntime = useMemo(() => {
    if (!needsLocalProjectRuntime) {
      return undefined
    }
    return getLocalProjectExecutionRuntimeContext(
      { activeRepoId, activeWorktreeId, projects, repos, settings, worktreesByRepo },
      worktreeId,
      'win32',
      {
        wslAvailable: windowsTerminalCapabilities.isLoading
          ? undefined
          : windowsTerminalCapabilities.wslAvailable,
        availableWslDistros: windowsTerminalCapabilities.isLoading
          ? null
          : windowsTerminalCapabilities.wslDistros
      }
    )
  }, [
    activeRepoId,
    activeWorktreeId,
    needsLocalProjectRuntime,
    projects,
    repos,
    settings,
    windowsTerminalCapabilities.isLoading,
    windowsTerminalCapabilities.wslAvailable,
    windowsTerminalCapabilities.wslDistros,
    worktreeId,
    worktreesByRepo
  ])
  const projectRuntimeShellMenuMode = getProjectRuntimeShellMenuMode(localProjectRuntime)
  const statusByRelativePath = useMemo(() => buildStatusMap(gitStatusEntries), [gitStatusEntries])
  const unifiedTabByVisibleId = useMemo(
    () => createUnifiedTabLookup(unifiedTabs, resolvedGroupId),
    [resolvedGroupId, unifiedTabs]
  )
  const workspaceHasSimulatorTab = useMemo(
    () => !selectFloatingGroupTabs && unifiedTabs.some((tab) => tab.contentType === 'simulator'),
    [selectFloatingGroupTabs, unifiedTabs]
  )
  const [managedBrowserCreationEnabled, mobileEmulatorCreationEnabled] =
    useAppStoreWithHostStatuses((state, statuses) => {
      const policy = getClientCreationActionPolicy(state, worktreeId, statuses)
      return [
        policy['managed-browser'].state === 'enabled',
        policy['mobile-emulator'].state === 'enabled'
      ] as const
    }, shallow)
  // Why: tab-wide launch/title hints are safe only before split; gate the view-mode toggle to the active leaf's agent.
  const toggleTabViewMode = useAppStore((s) => s.toggleTabViewMode)
  // Why: every retained TabBar observes the same hot maps; one selector shares their projections.
  const { tabAgentTypesByTabId, nativeChatTabWideFallbackUnsafeTabsById } = useAppStore(
    useShallow(selectTabBarAgentProjections)
  )
  const nativeChatTranscriptIsLocalReadable = useAppStore((s) =>
    isNativeChatTranscriptLocalReadable(getConnectionIdFromState(s, worktreeId))
  )

  return {
    generatedTabTitlesEnabled,
    mobileEmulatorEnabled,
    showMobileEmulatorIntroCallout,
    unifiedTabs,
    pinTab,
    unpinTab,
    defaultWindowsShell,
    defaultWindowsPowerShellImplementation,
    windowsTerminalCapabilities,
    showWindowsShellMenu,
    projectRuntimeShellMenuMode,
    resolvedGroupId,
    statusByRelativePath,
    unifiedTabByVisibleId,
    workspaceHasSimulatorTab,
    toggleTabViewMode,
    tabAgentTypesByTabId,
    nativeChatTabWideFallbackUnsafeTabsById,
    nativeChatTranscriptIsLocalReadable,
    managedBrowserCreationEnabled,
    mobileEmulatorCreationEnabled
  }
}
