import { useSupportedGroupHookSettings } from '@/components/settings/repository/hooks/use-supported-group-hook-settings'
import { getProjectGroupingSettings } from '../../../../../shared/project/grouping/project-grouping-settings'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import type { GeneralSubPage } from '../general/general-sub-pages'
import type { McpServerSubPage } from '../mcp-servers/mcp-server-sub-page'
import type { ProjectSettingsSubpage } from '../repository/project/ProjectSettingsHub'
import { useCallback, useMemo, useState } from 'react'
import type { OrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { DEFAULT_APP_FONT_FAMILY } from '../../../../../shared/app-lifecycle/appearance/app-font-family'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { usePluginFontFamilies } from '@/store/plugins/appearance/plugin-fonts'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import { isMacUserAgent, isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useScopedLinearConnection } from '@/components/integrations/task-trackers/linear-integration-card'
import { useSettingsCapabilitySkills } from './use-settings-capability-skills'
import {
  getFallbackTerminalFonts,
  mergeFontSuggestions,
  withPluginFontSuggestions
} from '../appearance/fonts/font-suggestions'
import { useTerminalConfigImport } from '../terminal/configuration/useTerminalConfigImport'
import { useWarpThemeImport } from '../terminal/themes/useWarpThemeImport'
import { getInitialMountedSectionIds } from './settings-load-performance'
import { useOptInOnlyExperimentRows } from '../advanced/use-opt-in-only-experiment-rows'
import {
  buildRepoIdToHostSelection,
  buildRepoIdToRepresentative,
  buildSettingsProjectList,
  removeSettingsProjectFromAllHosts
} from '../navigation/settings-project-list'
import { resolveSettingsHostScope } from '../host-scope/settings-host-scope'
import { useSettingsHostNavigation } from '../host-scope/use-settings-host-navigation'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import {
  blockRemovalForUnsavedFiles,
  projectRemovalTargets
} from '@/components/sidebar/workspace-actions/deletion/removal-unsaved-files'
import { appStoreActions } from '@/store/actions'

export function useSettingsStoreModel() {
  const hookSettingsGroups = useSupportedGroupHookSettings()
  const settings = useAppStoreKey('settings')
  const keybindings = useAppStoreKey('keybindings')
  const updateSettings = appStoreActions.updateSettings
  const updateSettingsOrThrow = appStoreActions.updateSettingsOrThrow
  const setActiveRuntimeEnvironmentPreference =
    appStoreActions.setActiveRuntimeEnvironmentPreference
  const fetchSettings = appStoreActions.fetchSettings
  const fetchKeybindings = appStoreActions.fetchKeybindings
  const closeSettingsPage = appStoreActions.closeSettingsPage
  const repos = useUserManagedRepos()
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const updateProject = appStoreActions.updateProject
  const updateRepo = appStoreActions.updateRepo
  const removeProject = appStoreActions.removeProject
  const settingsNavigationTarget = useAppStoreKey('settingsNavigationTarget')
  const clearSettingsTarget = appStoreActions.clearSettingsTarget
  const settingsProjectHostSelection = useAppStoreKey('settingsProjectHostSelection')
  const settingsProjectSetupSelection = useAppStoreKey('settingsProjectSetupSelection')
  const setSettingsProjectHostSelection = appStoreActions.setSettingsProjectHostSelection
  const settingsSearchQuery = useAppStoreKey('settingsSearchQuery')
  const setSettingsSearchQuery = appStoreActions.setSettingsSearchQuery
  const modelStates = useAppStoreKey('modelStates')
  const refreshModelStates = appStoreActions.refreshModelStates
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeEnvironmentCatalogHydrated = useAppStoreKey('runtimeEnvironmentCatalogHydrated')

  const projectHostSetupProjection = useProjectHostSetupProjection()
  const groupingSettings = getProjectGroupingSettings(settings)
  // Use navigation’s grouping inputs so pane and navigation lists agree.
  const settingsProjectList = useMemo(
    () =>
      buildSettingsProjectList(repos, {
        projects: projectHostSetupProjection.projects,
        projectHostSetups: projectHostSetupProjection.setups,
        groupingSettings
      }),
    [repos, projectHostSetupProjection, groupingSettings]
  )
  const repoIdToRepresentative = useMemo(
    () => buildRepoIdToRepresentative(settingsProjectList),
    [settingsProjectList]
  )
  // Deep links must choose the repo’s host before host-specific anchors render.
  const repoIdToHostSelection = useMemo(
    () => buildRepoIdToHostSelection(settingsProjectList),
    [settingsProjectList]
  )
  // Remove the entry’s setups on every host; split clones own separate entries.
  const removeProjectAllHosts = useCallback(
    async (setups: readonly ProjectHostSetup[]): Promise<void> => {
      // Block dirty removals because this confirmation cannot list files and leaves folders on disk.
      const targets = projectRemovalTargets(
        useAppStore.getState(),
        setups.map((setup) => ({ repoId: setup.repoId, hostId: setup.hostId }))
      )
      const name = setups[0]?.displayName ?? ''
      if (!blockRemovalForUnsavedFiles(useAppStore.getState, targets, name)) {
        await removeSettingsProjectFromAllHosts(setups, removeProject)
      }
    },
    [removeProject]
  )

  const [repoHooksMap, setRepoHooksMap] = useState<
    Record<string, { hasHooks: boolean; hooks: OrcaHooks | null; mayNeedUpdate: boolean }>
  >({})
  const systemPrefersDark = useSystemPrefersDark()
  const isWindows = isWindowsUserAgent()
  const isMac = isMacUserAgent()
  const isWebClient = isWebClientLocation()
  const showDesktopOnlySettings = !isWebClient
  const {
    settingsHostChoice,
    setSettingsHostChoice,
    nativeAccounts,
    releaseNativeAccounts,
    consumeSettingsNavigation
  } = useSettingsHostNavigation(settingsNavigationTarget)
  const defaultScope = defaultScopeHost(settings)
  const defaultRuntimeEnvironmentId =
    defaultScope.kind === 'environment' ? defaultScope.environmentId : null
  // Key by IDs so status-only catalog changes cannot restart host-scoped loads.
  const savedEnvironmentIdsKey = runtimeEnvironments.map((environment) => environment.id).join('\n')
  // Web clients use their serving host and cannot offer host selection.
  const settingsHostScope = useMemo(
    () =>
      resolveSettingsHostScope({
        choice: isWebClient ? null : settingsHostChoice,
        defaultEnvironmentId: defaultRuntimeEnvironmentId,
        savedEnvironmentIds: savedEnvironmentIdsKey ? savedEnvironmentIdsKey.split('\n') : [],
        catalogHydrated: runtimeEnvironmentCatalogHydrated
      }),
    [
      defaultRuntimeEnvironmentId,
      isWebClient,
      runtimeEnvironmentCatalogHydrated,
      savedEnvironmentIdsKey,
      settingsHostChoice
    ]
  )
  // Match navigation’s gate so the Linear entry and pane appear together for the picked host.
  const linearConnected = useScopedLinearConnection(settingsHostScope).connected
  const { orchestrationSkill, linearSkill, computerUseSkill, skillFreshnessApplies, skillPlan } =
    useSettingsCapabilitySkills({
      hostScope: settingsHostScope,
      linearConnected,
      showDesktopOnlySettings
    })
  const [voiceModelStatesLoading, setVoiceModelStatesLoading] = useState(showDesktopOnlySettings)
  const [scrollbackMode, setScrollbackMode] = useState<'preset' | 'custom'>('preset')
  const [prevScrollbackRows, setPrevScrollbackRows] = useState(settings?.terminalScrollbackRows)
  // Keep import state above sections so remounts cannot close the modal.
  const terminalConfigImport = useTerminalConfigImport(settings)
  const warpThemes = useWarpThemeImport(settings)
  const [installedFontSuggestions, setInstalledFontSuggestions] = useState<string[]>(
    mergeFontSuggestions([], getFallbackTerminalFonts())
  )
  const pluginFontFamilies = usePluginFontFamilies()
  // Why after the default: plugin fonts are few and would otherwise sink into the installed list.
  const fontSuggestions = useMemo(
    () => withPluginFontSuggestions(installedFontSuggestions, pluginFontFamilies),
    [installedFontSuggestions, pluginFontFamilies]
  )
  const terminalFontSuggestions = useMemo(
    () => fontSuggestions.filter((font) => font !== DEFAULT_APP_FONT_FAMILY),
    [fontSuggestions]
  )
  const [activeSectionId, setActiveSectionId] = useState('general')
  const [generalSubPage, setGeneralSubPage] = useState<GeneralSubPage | null>(null)
  const [mcpServerSubPage, setMcpServerSubPage] = useState<McpServerSubPage | null>(null)
  const [projectSubPage, setProjectSubPage] = useState<ProjectSettingsSubpage | null>(null)
  const [mountedSectionIds, setMountedSectionIds] = useState<Set<string>>(
    getInitialMountedSectionIds
  )
  const [pendingNavRequestTick, setPendingNavRequestTick] = useState(0)
  const [highlightedSettingsTarget, setHighlightedSettingsTarget] = useState<{ id: string } | null>(
    null
  )
  const [quickCommandAddIntentSignal, setQuickCommandAddIntentSignal] = useState(0)
  const [sshHostAddIntentSignal, setSshHostAddIntentSignal] = useState(0)
  const [remoteServerAddIntentSignal, setRemoteServerAddIntentSignal] = useState(0)
  const [hasUnsavedCommitPromptChanges, setHasUnsavedCommitPromptChanges] = useState(false)
  const [hasUnsavedBranchPromptChanges, setHasUnsavedBranchPromptChanges] = useState(false)
  const [hasUnsavedChatPromptChanges, setHasUnsavedChatPromptChanges] = useState(false)
  const [sourceControlAiPromptDiscardSignal, setSourceControlAiPromptDiscardSignal] = useState(0)
  const confirm = useConfirmationDialog()
  // Option-click unlocks hidden experiments for this session only.
  const [hiddenExperimentalUnlocked, setHiddenExperimentalUnlocked] = useState(false)
  const optInOnlyExperimentRows = useOptInOnlyExperimentRows(settings, hiddenExperimentalUnlocked)

  return {
    hookSettingsGroups,
    generalSubPage,
    setGeneralSubPage,
    mcpServerSubPage,
    setMcpServerSubPage,
    projectSubPage,
    setProjectSubPage,
    settings,
    keybindings,
    updateSettings,
    updateSettingsOrThrow,
    setActiveRuntimeEnvironmentPreference,
    fetchSettings,
    fetchKeybindings,
    closeSettingsPage,
    repos,
    projects,
    projectHostSetups,
    updateProject,
    updateRepo,
    settingsNavigationTarget,
    clearSettingsTarget,
    settingsProjectHostSelection,
    settingsProjectSetupSelection,
    setSettingsProjectHostSelection,
    settingsSearchQuery,
    setSettingsSearchQuery,
    modelStates,
    refreshModelStates,
    settingsProjectList,
    repoIdToRepresentative,
    repoIdToHostSelection,
    removeProjectAllHosts,
    repoHooksMap,
    setRepoHooksMap,
    systemPrefersDark,
    isWindows,
    isMac,
    isWebClient,
    showDesktopOnlySettings,
    linearConnected,
    orchestrationSkill,
    linearSkill,
    computerUseSkill,
    skillFreshnessApplies,
    skillPlan,
    voiceModelStatesLoading,
    setVoiceModelStatesLoading,
    scrollbackMode,
    setScrollbackMode,
    prevScrollbackRows,
    setPrevScrollbackRows,
    terminalConfigImport,
    warpThemes,
    fontSuggestions,
    setFontSuggestions: setInstalledFontSuggestions,
    terminalFontSuggestions,
    activeSectionId,
    setActiveSectionId,
    mountedSectionIds,
    setMountedSectionIds,
    pendingNavRequestTick,
    setPendingNavRequestTick,
    highlightedSettingsTarget,
    setHighlightedSettingsTarget,
    quickCommandAddIntentSignal,
    setQuickCommandAddIntentSignal,
    sshHostAddIntentSignal,
    setSshHostAddIntentSignal,
    remoteServerAddIntentSignal,
    setRemoteServerAddIntentSignal,
    hasUnsavedCommitPromptChanges,
    setHasUnsavedCommitPromptChanges,
    hasUnsavedBranchPromptChanges,
    setHasUnsavedBranchPromptChanges,
    hasUnsavedChatPromptChanges,
    setHasUnsavedChatPromptChanges,
    sourceControlAiPromptDiscardSignal,
    setSourceControlAiPromptDiscardSignal,
    confirm,
    hiddenExperimentalUnlocked,
    setHiddenExperimentalUnlocked,
    optInOnlyExperimentRows,
    runtimeEnvironments,
    settingsHostScope,
    nativeAccounts,
    releaseNativeAccounts,
    consumeSettingsNavigation,
    setSettingsHostChoice
  }
}

export type SettingsStoreModel = ReturnType<typeof useSettingsStoreModel>
