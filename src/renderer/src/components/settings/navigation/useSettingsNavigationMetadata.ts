import { shallow } from 'zustand/shallow'
import { useShallow } from 'zustand/react/shallow'
import { getProjectGroupingSettings } from '../../../../../shared/project/grouping/project-grouping-settings'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useSupportedGroupHookSettings } from '../repository/hooks/use-supported-group-hook-settings'
import { useMemo } from 'react'
import {
  getRuntimeEnvironmentsSearchEntry,
  getWebRuntimeEnvironmentsSearchEntry
} from '@/components/settings/runtime-environments/catalog/runtime-environments-search'
import { getTerminalPaneSearchEntries } from '@/components/settings/terminal/terminal-search'
import { isMacUserAgent, isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { useLinearProviderConnected } from '@/lib/work-items/linear/useLinearProviderConnected'
import { getClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useSettingsNavigationWindowsHost } from './use-settings-navigation-windows-host'
import { useWindowsTerminalCapabilityOwnerKey } from '../../../runtime/hosts/capabilities/useWindowsTerminalCapabilityOwnerKey'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStore } from '@/store/index'
import { hasDefaultWorktreeHostChoice } from '@/components/settings/general/default-worktree-host-search'
import {
  isWorktreeCardStyleInSettings,
  selectDrawsNewWorktreeCards
} from '@/store/appearance/worktree-card-style'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import {
  useChatSettingsOwnPermissions,
  useStructuredAgentSessionHostQueuesMessages
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import {
  buildCapabilitySettingsSections,
  buildSetupSettingsSections
} from './settings-navigation-capability-sections'
import { buildInterfaceSettingsSections } from './settings-navigation-interface-sections'
import {
  buildBotSettingsSections,
  buildBotsPageSettingsSections
} from './settings-navigation-bots-sections'
import {
  buildProjectSettingsSections,
  buildRemoteSettingsSections
} from './settings-navigation-remote-sections'
import { buildWorkflowSettingsSections } from './settings-navigation-workflow-sections'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useMcpServersAvailable } from './use-mcp-servers-available'
import {
  getOptInOnlyExperimentVisibility,
  type OptInOnlyExperimentVisibility
} from '../advanced/experimental-search'
import { isOrcaAccountSelfDeleteAvailable } from '../../../../../shared/orca-profiles/account-deletion'
import { isFloatingWorkspaceInSettings } from '../../../../../shared/settings/floating-workspace-cohort'
import { isWorkspaceBoardAvailable } from '../../../../../shared/settings/workspace-board-availability'
import { selectFloatingWorkspaceShortcutsActive } from '../../../store/slices/keybindings/floating-workspace-shortcuts-selector'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { SettingsNavSection } from '@/components/settings/navigation/settings-navigation-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SettingsNavigationBuildOptions } from './settings-navigation-build-options'

export function buildSettingsNavigationMetadata(
  {
    isMac,
    isWindows,
    isLocalWindowsHost = isWindows,
    isWindowsTerminalHost = isWindows,
    isWebClient,
    botsEnabled = true,
    hostQueuesMessages = false,
    typedChatPermissions = false,
    managedBrowserCreationEnabled = !isWebClient,
    mobileEmulatorCreationEnabled = !isWebClient,
    showWorkspaceCardLayout = true,
    worktreeCardStyleInSettings = false,
    floatingWorkspaceInSettings = false,
    floatingWorkspaceShortcutsActive = false,
    workspaceBoardAvailable = true,
    isDev = import.meta.env.DEV,
    showAgentDashboardExperiment = false,
    isLinearConnected = false,
    accountSelfDeleteAvailable = false,
    mcpServersAvailable = false,
    defaultWorktreeHostAvailable = false,
    repos,
    bots = [],
    projectGroups,
    projectGrouping
  }: Partial<Omit<SettingsNavigationBuildOptions, 'optInOnlyExperiments'>> &
    Pick<SettingsNavigationBuildOptions, 'isMac' | 'isWindows' | 'isWebClient' | 'repos'> & {
      showAgentDashboardExperiment?: boolean
    },
  t?: Translate
): SettingsNavSection[] {
  const terminalPaneSearchEntries = getTerminalPaneSearchEntries(
    { isWindows, isWindowsTerminalHost, isMac },
    t
  )
  const runtimeEnvironmentsSearchEntry = isWebClient
    ? getWebRuntimeEnvironmentsSearchEntry()
    : getRuntimeEnvironmentsSearchEntry()
  const reposById = new Map<string, Repo>()
  for (const repo of repos) {
    if (!reposById.has(repo.id)) {
      reposById.set(repo.id, repo)
    }
  }
  const options: SettingsNavigationBuildOptions = {
    isMac,
    isWindows,
    isLocalWindowsHost,
    isWindowsTerminalHost,
    isWebClient,
    botsEnabled,
    hostQueuesMessages,
    typedChatPermissions,
    managedBrowserCreationEnabled,
    mobileEmulatorCreationEnabled,
    showWorkspaceCardLayout,
    worktreeCardStyleInSettings,
    floatingWorkspaceInSettings,
    floatingWorkspaceShortcutsActive,
    workspaceBoardAvailable,
    isDev,
    optInOnlyExperiments: {
      agentDashboard: showAgentDashboardExperiment
    },
    isLinearConnected,
    accountSelfDeleteAvailable,
    mcpServersAvailable,
    defaultWorktreeHostAvailable,
    repos,
    bots,
    projectGroups,
    projectGrouping
  }

  return [
    ...buildCapabilitySettingsSections(options, t),
    ...buildSetupSettingsSections(options, t),
    ...buildBotsPageSettingsSections(options),
    ...buildWorkflowSettingsSections(options, terminalPaneSearchEntries, t),
    ...buildInterfaceSettingsSections(options, t),
    ...buildRemoteSettingsSections(options, runtimeEnvironmentsSearchEntry, t),
    // Directly above Projects, as bots sit above the projects in the sidebar.
    ...buildBotSettingsSections(options),
    ...buildProjectSettingsSections(options, reposById, t)
  ]
}

const NO_SETTINGS_NAV_SECTIONS: SettingsNavSection[] = []

/** `pickedHost`: Settings' own host picker, which can show MCP servers on a host the default isn't.
 *  `optInOnlyExperimentRows`: the Settings page's per-visit rows; elsewhere the live settings decide. */
export function useSettingsNavigationMetadata(
  pickedHost?: RuntimeClientTarget,
  enabled = true,
  optInOnlyExperimentRows?: OptInOnlyExperimentVisibility
): SettingsNavSection[] {
  const t = useTranslate()
  // The locale subscription must also invalidate the memo or labels retain the previous language.
  const languageRevision = useUiLanguageRevision()
  const projectGroups = useSupportedGroupHookSettings()
  const repos = useUserManagedRepos()
  const botsEnabled = useBotsEnabled()
  const bots = useBots(botsEnabled)
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const {
    scopeHostEnvId,
    worktreeCardStyleInSettings,
    floatingWorkspaceInSettings,
    workspaceBoardAvailable,
    showAgentDashboardExperiment
  } = useAppStore(
    useShallow((state) => ({
      scopeHostEnvId: state.settings?.activeRuntimeEnvironmentId,
      worktreeCardStyleInSettings: isWorktreeCardStyleInSettings(state.settings),
      floatingWorkspaceInSettings: isFloatingWorkspaceInSettings(state.settings),
      workspaceBoardAvailable: isWorkspaceBoardAvailable(state.settings),
      showAgentDashboardExperiment:
        optInOnlyExperimentRows?.agentDashboard ??
        getOptInOnlyExperimentVisibility(state.settings).agentDashboard
    }))
  )
  const groupingSettings = useAppStore(
    useShallow((state) => getProjectGroupingSettings(state.settings))
  )
  const [managedBrowserCreationEnabled, mobileEmulatorCreationEnabled] =
    useAppStoreWithHostStatuses((state, statuses) => {
      const policy = getClientCreationActionPolicy(state, state.activeWorktreeId, statuses)
      return [
        policy['managed-browser'].state === 'enabled',
        policy['mobile-emulator'].state === 'enabled'
      ] as const
    }, shallow)
  const showWorkspaceCardLayout = !useAppStore(selectDrawsNewWorktreeCards)
  const floatingWorkspaceShortcutsActive = useAppStore(selectFloatingWorkspaceShortcutsActive)
  const typedChatPermissions = useChatSettingsOwnPermissions()
  const hostQueuesMessages = useStructuredAgentSessionHostQueuesMessages({ kind: 'local' })
  const isMac = isMacUserAgent()
  const isWindows = isWindowsUserAgent()
  const isWebClient = isWebClientLocation()
  const isLinearConnected = useLinearProviderConnected()
  const accountSelfDeleteAvailable = useAppStore(
    (state) => !isWebClient && isOrcaAccountSelfDeleteAvailable(state.orcaProfileAuthStatus)
  )
  const defaultWorktreeHostAvailable = useAppStore((state) =>
    hasDefaultWorktreeHostChoice({
      runtimeEnvironments: state.runtimeEnvironments,
      sshTargetLabels: state.sshTargetLabels,
      defaultWorktreeHostId: state.settings?.defaultWorktreeHostId
    })
  )
  // Why: navigation is shared with the palette, which has no host picker.
  const runtimeTarget = useAppStore(useShallow((state) => defaultScopeHost(state.settings)))
  const mcpServersAvailable = useMcpServersAvailable(
    isWebClient ? { kind: 'local' } : runtimeTarget,
    isWebClient ? undefined : pickedHost
  )
  const { isLocalWindowsHost, isWindowsTerminalHost } = useSettingsNavigationWindowsHost({
    isWindows,
    isWebClient,
    runtimeTarget,
    windowsTerminalCapabilityOwnerKey: useWindowsTerminalCapabilityOwnerKey(scopeHostEnvId)
  })

  return useMemo(
    () =>
      enabled
        ? buildSettingsNavigationMetadata(
            {
              isMac,
              isWindows,
              isLocalWindowsHost,
              isWindowsTerminalHost,
              isWebClient,
              botsEnabled,
              hostQueuesMessages,
              typedChatPermissions,
              managedBrowserCreationEnabled,
              mobileEmulatorCreationEnabled,
              showWorkspaceCardLayout,
              worktreeCardStyleInSettings,
              floatingWorkspaceInSettings,
              floatingWorkspaceShortcutsActive,
              workspaceBoardAvailable,
              isDev: import.meta.env.DEV,
              showAgentDashboardExperiment,
              isLinearConnected,
              accountSelfDeleteAvailable,
              mcpServersAvailable,
              defaultWorktreeHostAvailable,
              repos,
              bots,
              projectGroups,
              projectGrouping: {
                projects: projectHostSetupProjection.projects,
                projectHostSetups: projectHostSetupProjection.setups,
                groupingSettings
              }
            },
            t
          )
        : NO_SETTINGS_NAV_SECTIONS,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() inside buildSettingsNavigationMetadata reads the UI language and catalogs implicitly.
    [
      isMac,
      isWindows,
      isLocalWindowsHost,
      isWindowsTerminalHost,
      isWebClient,
      botsEnabled,
      hostQueuesMessages,
      typedChatPermissions,
      managedBrowserCreationEnabled,
      mobileEmulatorCreationEnabled,
      showWorkspaceCardLayout,
      worktreeCardStyleInSettings,
      floatingWorkspaceInSettings,
      floatingWorkspaceShortcutsActive,
      workspaceBoardAvailable,
      showAgentDashboardExperiment,
      isLinearConnected,
      accountSelfDeleteAvailable,
      mcpServersAvailable,
      defaultWorktreeHostAvailable,
      repos,
      bots,
      projectGroups,
      projectHostSetupProjection,
      groupingSettings,
      languageRevision,
      t,
      enabled
    ]
  )
}
