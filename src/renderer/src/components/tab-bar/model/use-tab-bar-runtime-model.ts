import { shallow, useShallow } from '@/store/shallow'
import { BUILT_IN_WINDOWS_TERMINAL_SHELLS } from '#shared/shell/launch/windows-terminal-shell'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '../../../store/index'
import { useAppStoreEntry, useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  resolveTerminalCreatedShell,
  terminalCreatedShellKeys
} from '@/store/terminals/tabs/creation/terminal-created-shell'
import { useWorktreeGitStatusMap } from '@/lib/source-control/paths/use-worktree-git-status-maps'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { isNativeChatTranscriptLocalReadable } from '#shared/native-chat/transcript/messages/native-chat-transcript-readability'
import {
  getKnownExecutionHostIdForWorktree,
  runtimeEnvironmentIdOrLocalUnlessTwin
} from '@/lib/workspace/ownership/worktree-runtime-owner'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isFolderRepo } from '#shared/repository/repo-kind'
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
import type { GitFileStatus } from '#shared/git/status/git-status-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import type { TabPinOptions } from '@/store/slices/tabs/tabs-slice-contract'
import { appStoreActions } from '@/store/actions'

const isWindows = navigator.userAgent.includes('Windows')
export const isMacOs = navigator.userAgent.includes('Mac')
type AppStoreState = ReturnType<typeof useAppStore.getState>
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
  const generatedTabTitlesEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.tabAutoGenerateTitle === true
  )
  const mobileEmulatorEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.mobileEmulatorEnabled !== false
  )
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  const mobileEmulatorTabIntroDismissed = useAppStoreKey('mobileEmulatorTabIntroDismissed')
  const showMobileEmulatorIntroCallout = shouldShowMobileEmulatorTabIntro({
    persistedUIReady,
    mobileEmulatorTabIntroDismissed,
    mobileEmulatorEnabled,
    isMacOs
  })
  const showGitStatusBadges = useAppStore((s) => {
    if (!s.gitStatusByWorktree[worktreeId]?.length) {
      return false
    }
    const hostId = getKnownExecutionHostIdForWorktree(s, worktreeId)
    const repo =
      hostId && findIndexedRepoOwnerForHost(s.repos, getRepoIdFromWorktreeId(worktreeId), hostId)
    return !(repo && isFolderRepo(repo))
  })
  const statusByRelativePath = useWorktreeGitStatusMap(worktreeId, showGitStatusBadges)
  const unifiedTabs = useAppStoreEntry('unifiedTabsByWorktree', worktreeId) ?? EMPTY_UNIFIED_TABS
  const { pinTab, unpinTab } = appStoreActions
  const activeGroupIdForWorktree = useAppStoreEntry(
    'activeGroupIdByWorktree',
    groupId ? null : worktreeId
  )
  const defaultWindowsShell = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalWindowsShell ?? 'powershell.exe'
  )
  const defaultWindowsPowerShellImplementation = useAppStoreKey(
    'settings',
    resolveWindowsPowerShellImplementationSetting
  )
  // Why: use the worktree's owning host so offered Windows shells match the host that actually runs the terminal.
  const activeRuntimeEnvironmentId = useAppStore((s) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(s, worktreeId)
  )
  // Why: retained tab strips rerun selectors on every store write; reuse canonical indexes, don't flatten both slices here.
  const worktreeConnectionId = useAppStore(
    (s) => getConnectionIdFromState(s, worktreeId)?.trim() || null
  )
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
  const showWindowsShellMenu = shouldShowWindowsShellMenu({
    activeRuntimeEnvironmentId,
    // Why not the SSH state's platform: an SSH terminal ignores the shell picked here.
    hostPlatform: windowsTerminalCapabilities.hostPlatform,
    isWindowsClient: isWindows,
    worktreeHasRemoteConnection: Boolean(worktreeConnectionId)
  })
  // Subscribe to project/worktree maps only for the local shell menu; their routine writes otherwise repaint every retained strip.
  const needsLocalProjectRuntime =
    showWindowsShellMenu && !activeRuntimeEnvironmentId?.trim() && !worktreeConnectionId
  const settings = useAppStoreKey('settings', (settings) =>
    needsLocalProjectRuntime ? settings : null
  )
  const projects = useAppStoreKey('projects', (projects) =>
    needsLocalProjectRuntime ? projects : EMPTY_PROJECTS
  )
  const repos = useAppStoreKey('repos', (repos) => (needsLocalProjectRuntime ? repos : EMPTY_REPOS))
  const worktreesByRepo = useAppStore((s) =>
    needsLocalProjectRuntime ? selectWorktreesByRepo(s) : EMPTY_WORKTREES_BY_REPO
  )
  // Gated like the maps above: every retained strip would otherwise re-render on each workspace switch.
  const activeRepoId = useAppStoreKey('activeRepoId', (activeRepoId) =>
    needsLocalProjectRuntime ? activeRepoId : null
  )
  const activeWorktreeId = useAppStoreKey('activeWorktreeId', (activeWorktreeId) =>
    needsLocalProjectRuntime ? activeWorktreeId : null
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
  const localWindowsMenu = isWindows && !isWebClient && needsLocalProjectRuntime
  // A folder can run in WSL even on a Windows drive, or use the host despite a WSL path.
  const folderShell = useAppStoreFieldsWhen(
    localWindowsMenu &&
      isWindowsAbsolutePathLike(defaultWindowsShell) &&
      parseWorkspaceKey(worktreeId)?.type === 'folder',
    terminalCreatedShellKeys,
    (state) =>
      resolveTerminalCreatedShell(state, worktreeId, undefined, undefined, undefined)
        .createdShellOverride,
    undefined
  )
  const resolvedGroupId = groupId ?? activeGroupIdForWorktree ?? worktreeId
  const unifiedTabByVisibleId = useMemo(
    () => createUnifiedTabLookup(unifiedTabs, resolvedGroupId),
    [resolvedGroupId, unifiedTabs]
  )
  const workspaceHasSimulatorTab = useMemo(
    () => unifiedTabs.some((tab) => tab.contentType === 'simulator'),
    [unifiedTabs]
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
  const toggleTabViewMode = appStoreActions.toggleTabViewMode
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
    // An executable path from this desktop's settings never describes a remote host.
    defaultWindowsShell: localWindowsMenu
      ? (folderShell ?? defaultWindowsShell)
      : (BUILT_IN_WINDOWS_TERMINAL_SHELLS.find((shell) => shell === defaultWindowsShell) ??
        'powershell.exe'),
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
