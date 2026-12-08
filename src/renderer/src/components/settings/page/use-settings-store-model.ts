import { useSupportedGroupHookSettings } from '@/components/settings/repository/hooks/use-supported-group-hook-settings'
import { getProjectGroupingSettings } from '../../../../../shared/project/grouping/project-grouping-settings'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import type { GeneralSubPage } from '../general/general-sub-pages'
import type { McpServerSubPage } from '../mcp-servers/mcp-server-sub-page'
import type { ProjectSettingsSubpage } from '../repository/project/ProjectSettingsHub'
import { useCallback, useMemo, useState } from 'react'
import { useOrcaCloudApiAvailable } from '@/hooks/useOrcaCloudApiAvailability'
import type { OrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { DEFAULT_APP_FONT_FAMILY } from '../../../../../shared/app-lifecycle/appearance/app-font-family'
import { useAppStore } from '../../../store/index'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { usePluginFontFamilies } from '@/store/plugins/appearance/plugin-fonts'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import { isMacUserAgent, isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  COMPUTER_USE_SKILL_NAME,
  LINEAR_AGENT_SKILL_NAMES,
  ORCHESTRATION_SKILL_NAME
} from '@/lib/skills/installation/agent-feature-skill-names'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkill,
  useInstalledAgentSkillNames
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { useLinearProviderConnected } from '@/lib/work-items/linear/useLinearProviderConnected'
import { useSkillFreshness } from '@/hooks/skills/freshness/useSkillFreshness'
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

export function useSettingsStoreModel() {
  const hookSettingsGroups = useSupportedGroupHookSettings()
  const settings = useAppStore((s) => s.settings)
  const keybindings = useAppStore((s) => s.keybindings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const updateSettingsOrThrow = useAppStore((s) => s.updateSettingsOrThrow)
  const setActiveRuntimeEnvironmentPreference = useAppStore(
    (s) => s.setActiveRuntimeEnvironmentPreference
  )
  const fetchSettings = useAppStore((s) => s.fetchSettings)
  const fetchKeybindings = useAppStore((s) => s.fetchKeybindings)
  const closeSettingsPage = useAppStore((s) => s.closeSettingsPage)
  const repos = useUserManagedRepos()
  const projects = useAppStore((s) => s.projects)
  const projectHostSetups = useAppStore((s) => s.projectHostSetups)
  const updateProject = useAppStore((s) => s.updateProject)
  const updateRepo = useAppStore((s) => s.updateRepo)
  const removeProject = useAppStore((s) => s.removeProject)
  const settingsNavigationTarget = useAppStore((s) => s.settingsNavigationTarget)
  const clearSettingsTarget = useAppStore((s) => s.clearSettingsTarget)
  const settingsProjectHostSelection = useAppStore((s) => s.settingsProjectHostSelection)
  const settingsProjectSetupSelection = useAppStore((s) => s.settingsProjectSetupSelection)
  const setSettingsProjectHostSelection = useAppStore((s) => s.setSettingsProjectHostSelection)
  const settingsSearchQuery = useAppStore((s) => s.settingsSearchQuery)
  const setSettingsSearchQuery = useAppStore((s) => s.setSettingsSearchQuery)
  const modelStates = useAppStore((s) => s.modelStates)
  const refreshModelStates = useAppStore((s) => s.refreshModelStates)
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const runtimeEnvironmentCatalogHydrated = useAppStore((s) => s.runtimeEnvironmentCatalogHydrated)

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
  // Match navigation’s gate so the Linear entry and pane appear together.
  const linearConnected = useLinearProviderConnected()
  // Orca Cloud API keys + routines: private/hosted builds only, same gate as navigation.
  const orcaCloudApiAvailable = useOrcaCloudApiAvailable()
  const activeSkillRuntime = useActiveProjectSkillRuntime()
  const orchestrationSkill = useInstalledAgentSkill(ORCHESTRATION_SKILL_NAME, {
    discoveryTarget: activeSkillRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })
  const linearSkill = useInstalledAgentSkillNames(LINEAR_AGENT_SKILL_NAMES, {
    enabled: linearConnected,
    discoveryTarget: activeSkillRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })
  const computerUseSkill = useInstalledAgentSkill(COMPUTER_USE_SKILL_NAME, {
    enabled: showDesktopOnlySettings,
    discoveryTarget: activeSkillRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })
  const skillFreshnessApplies = activeSkillRuntime.bundledSkillTarget !== null
  const { plan: skillPlan } = useSkillFreshness(activeSkillRuntime.bundledSkillTarget)
  const [voiceModelStatesLoading, setVoiceModelStatesLoading] = useState(showDesktopOnlySettings)
  const [scrollbackMode, setScrollbackMode] = useState<'preset' | 'custom'>('preset')
  const [prevScrollbackRows, setPrevScrollbackRows] = useState(settings?.terminalScrollbackRows)
  // Keep import state above sections so remounts cannot close the modal.
  const terminalConfigImport = useTerminalConfigImport(updateSettings, settings)
  const warpThemes = useWarpThemeImport(updateSettings, settings)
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
    orcaCloudApiAvailable,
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
