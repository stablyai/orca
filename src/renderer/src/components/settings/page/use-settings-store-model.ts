import { useSupportedGroupHookSettings } from '@/components/settings/repository/hooks/use-supported-group-hook-settings'
import { getProjectGroupingSettings } from '#shared/project/grouping/project-grouping-settings'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import type { GeneralSubPage } from '../general/general-sub-pages'
import type { McpServerSubPage } from '../mcp-servers/mcp-server-sub-page'
import type { ProjectSettingsSubpage } from '../repository/project/ProjectSettingsHub'
import { useCallback, useMemo, useState } from 'react'
import type { SettingsRepoHooksMap } from '../navigation/use-settings-repo-hooks-inspection'
import type { ProjectHostSetup } from '#shared/project/project-types'
import { DEFAULT_APP_FONT_FAMILY } from '#shared/app-lifecycle/appearance/app-font-family'
import { DESKTOP_TERMINAL_SCROLLBACK_ROW_PRESETS } from '#shared/terminal/replay/terminal-scrollback-policy'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { usePluginFontFamilies } from '@/store/plugins/appearance/plugin-fonts'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import { isMacUserAgent, isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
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
import { resolveSettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { isSameHost } from '@/components/integrations/task-trackers/integration-card-connection'
import { usePickedPreflightCardStatuses } from '@/components/integrations/source-control/source-control-preflight-card-status'
import { useSettingsHostNavigation } from '../host-scope/use-settings-host-navigation'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import {
  blockRemovalForUnsavedFilesInAnyWindow,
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
      if (!(await blockRemovalForUnsavedFilesInAnyWindow(useAppStore.getState, targets, name))) {
        await removeSettingsProjectFromAllHosts(setups, removeProject)
      }
    },
    [removeProject]
  )

  const [repoHooksMap, setRepoHooksMap] = useState<SettingsRepoHooksMap>({})
  const systemPrefersDark = useSystemPrefersDark()
  const isWindows = isWindowsUserAgent()
  const isMac = isMacUserAgent()
  const isWebClient = isWebClientLocation()
  const showDesktopOnlySettings = !isWebClient
  // Match navigation’s gate so the Linear entry and pane appear together.
  const linearConnected = useLinearProviderConnected()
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
  const [scrollbackMode, setScrollbackMode] = useState<'preset' | 'custom'>(() => {
    const rows = settings?.terminalScrollbackRows
    return rows === undefined ||
      DESKTOP_TERMINAL_SCROLLBACK_ROW_PRESETS.some((preset) => preset === rows)
      ? 'preset'
      : 'custom'
  })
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
  // A pending target must not start on its own section, or a toggle link would close Settings as it opens.
  const [activeSectionId, setActiveSectionId] = useState(() =>
    settingsNavigationTarget ? 'general' : useAppStore.getState().lastSettingsSectionId
  )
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
  const resolveHostScope = useCallback(
    (choice: RuntimeClientTarget | null) =>
      resolveSettingsHostScope({
        choice,
        defaultEnvironmentId: defaultRuntimeEnvironmentId,
        savedEnvironmentIds: savedEnvironmentIdsKey ? savedEnvironmentIdsKey.split('\n') : [],
        catalogHydrated: runtimeEnvironmentCatalogHydrated
      }),
    [defaultRuntimeEnvironmentId, runtimeEnvironmentCatalogHydrated, savedEnvironmentIdsKey]
  )
  // For pages without a Host menu, where a picked host must not count.
  const defaultHostScope = useMemo(() => resolveHostScope(null), [resolveHostScope])
  // Read here so the checklist's tick, cards and sidebar count share one answer.
  const storePreflightHost = useAppStoreKey('preflightStatusHost')
  const storeReadsDefaultHost =
    defaultHostScope.available &&
    (!storePreflightHost || isSameHost(storePreflightHost.target, defaultHostScope.target))
  const defaultHostPreflight = usePickedPreflightCardStatuses(
    isWebClient || storeReadsDefaultHost ? undefined : defaultHostScope
  )
  // Web clients use their serving host and cannot offer host selection.
  const settingsHostScope = useMemo(
    () => resolveHostScope(isWebClient ? null : settingsHostChoice),
    [isWebClient, resolveHostScope, settingsHostChoice]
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
    setHiddenExperimentalUnlocked,
    optInOnlyExperimentRows,
    runtimeEnvironments,
    defaultHostScope,
    defaultHostPreflight,
    settingsHostScope,
    nativeAccounts,
    releaseNativeAccounts,
    consumeSettingsNavigation,
    setSettingsHostChoice
  }
}

export type SettingsStoreModel = ReturnType<typeof useSettingsStoreModel>
