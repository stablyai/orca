import { shallow } from 'zustand/shallow'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useSupportedGroupHookSettings } from '../repository/hooks/use-supported-group-hook-settings'
import type { ProjectGroupSettingsEntry } from '../repository/hooks/use-supported-group-hook-settings'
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
import {
  isWindowsTerminalCapabilityHost,
  useWindowsTerminalCapabilities
} from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { isRexBackendSettingAvailable } from '@/components/settings/terminal/rex-backend-search'
import { useAppStore } from '@/store/index'
import {
  isWorktreeCardStyleInSettings,
  selectDrawsNewWorktreeCards
} from '@/store/appearance/worktree-card-style'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import {
  useChatSettingsOwnPermissions,
  useStructuredAgentSessionHostQueuesMessages
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { ProjectGroupingModel } from '../../../../../shared/sidebar-list/sections/project-section-grouping'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import type { Bot } from '../../../../../shared/bot-types'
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
import { useWindowsTerminalCapabilityOwnerKey } from '../../../runtime/hosts/capabilities/useWindowsTerminalCapabilityOwnerKey'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useMcpServersAvailable } from './use-mcp-servers-available'
import {
  getOptInOnlyExperimentVisibility,
  type OptInOnlyExperimentVisibility
} from '../advanced/experimental-search'
import { isOrcaAccountSelfDeleteAvailable } from '../../../../../shared/orca-profiles/account-deletion'
import { isFloatingWorkspaceInSettings } from '../../../../../shared/settings/floating-workspace-cohort'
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
    isRexTerminalHost = false,
    botsEnabled = true,
    hostQueuesMessages = false,
    typedChatPermissions = false,
    managedBrowserCreationEnabled = !isWebClient,
    mobileEmulatorCreationEnabled = !isWebClient,
    showWorkspaceCardLayout = true,
    worktreeCardStyleInSettings = false,
    floatingWorkspaceInSettings = false,
    floatingWorkspaceShortcutsActive = false,
    isDev = import.meta.env.DEV,
    showAgentDashboardExperiment = false,
    showTerminalAttentionExperiment = false,
    isLinearConnected = false,
    accountSelfDeleteAvailable = false,
    mcpServersAvailable = false,
    repos,
    bots = [],
    projectGroups,
    projectGrouping
  }: {
    isMac: boolean
    isWindows: boolean
    isLocalWindowsHost?: boolean
    isWindowsTerminalHost?: boolean
    isWebClient: boolean
    isRexTerminalHost?: boolean
    botsEnabled?: boolean
    hostQueuesMessages?: boolean
    typedChatPermissions?: boolean
    managedBrowserCreationEnabled?: boolean
    mobileEmulatorCreationEnabled?: boolean
    showWorkspaceCardLayout?: boolean
    worktreeCardStyleInSettings?: boolean
    floatingWorkspaceInSettings?: boolean
    floatingWorkspaceShortcutsActive?: boolean
    isDev?: boolean
    showAgentDashboardExperiment?: boolean
    showTerminalAttentionExperiment?: boolean
    isLinearConnected?: boolean
    accountSelfDeleteAvailable?: boolean
    mcpServersAvailable?: boolean
    projectGroups?: readonly ProjectGroupSettingsEntry[]
    repos: readonly Repo[]
    bots?: readonly Bot[]
    projectGrouping?: ProjectGroupingModel
  },
  t?: Translate
): SettingsNavSection[] {
  const terminalPaneSearchEntries = getTerminalPaneSearchEntries(
    { isWindows, isWindowsTerminalHost, isMac, isRexTerminalHost },
    t
  )
  const runtimeEnvironmentsSearchEntry = isWebClient
    ? getWebRuntimeEnvironmentsSearchEntry()
    : getRuntimeEnvironmentsSearchEntry()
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
    isDev,
    optInOnlyExperiments: {
      agentDashboard: showAgentDashboardExperiment,
      terminalAttention: showTerminalAttentionExperiment
    },
    isLinearConnected,
    accountSelfDeleteAvailable,
    mcpServersAvailable,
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
    ...buildProjectSettingsSections(options, t)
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
  const repos = useAppStore((state) => state.repos)
  const botsEnabled = useBotsEnabled()
  const bots = useBots(botsEnabled)
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const settings = useAppStore((state) => state.settings)
  const optInOnlyExperiments = optInOnlyExperimentRows ?? getOptInOnlyExperimentVisibility(settings)
  const [managedBrowserCreationEnabled, mobileEmulatorCreationEnabled] =
    useAppStoreWithHostStatuses((state, statuses) => {
      const policy = getClientCreationActionPolicy(state, state.activeWorktreeId, statuses)
      return [
        policy['managed-browser'].state === 'enabled',
        policy['mobile-emulator'].state === 'enabled'
      ] as const
    }, shallow)
  const showWorkspaceCardLayout = !useAppStore(selectDrawsNewWorktreeCards)
  const worktreeCardStyleInSettings = isWorktreeCardStyleInSettings(settings)
  const floatingWorkspaceInSettings = isFloatingWorkspaceInSettings(settings)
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
  const windowsTerminalCapabilityOwnerKey = useWindowsTerminalCapabilityOwnerKey(
    settings?.activeRuntimeEnvironmentId
  )
  // Why: navigation is shared with the palette, which has no host picker.
  const runtimeTarget = defaultScopeHost(settings)
  const mcpServersAvailable = useMcpServersAvailable(
    isWebClient ? { kind: 'local' } : runtimeTarget,
    isWebClient ? undefined : pickedHost
  )
  const capabilityLoadTarget = isWebClient ? { kind: 'local' as const } : runtimeTarget
  const windowsTerminalCapabilities = useWindowsTerminalCapabilities(
    isWindows || isWebClient || runtimeTarget.kind === 'environment',
    false,
    windowsTerminalCapabilityOwnerKey,
    capabilityLoadTarget
  )
  const isLocalWindowsHost = isWindowsTerminalCapabilityHost({
    isWindowsRenderer: isWindows,
    isWebClient,
    target: { kind: 'local' },
    hostPlatform:
      isWebClient || runtimeTarget.kind === 'local'
        ? windowsTerminalCapabilities.hostPlatform
        : null
  })
  // Why: the palette has no host picker, so it follows the host Settings opens on.
  const isRexTerminalHost =
    !isWebClient && isRexBackendSettingAvailable(pickedHost ?? runtimeTarget)
  const isWindowsTerminalHost = isWindowsTerminalCapabilityHost({
    isWindowsRenderer: isWindows,
    isWebClient,
    target: runtimeTarget,
    hostPlatform: windowsTerminalCapabilities.hostPlatform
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
              isRexTerminalHost,
              botsEnabled,
              hostQueuesMessages,
              typedChatPermissions,
              managedBrowserCreationEnabled,
              mobileEmulatorCreationEnabled,
              showWorkspaceCardLayout,
              worktreeCardStyleInSettings,
              floatingWorkspaceInSettings,
              floatingWorkspaceShortcutsActive,
              isDev: import.meta.env.DEV,
              showAgentDashboardExperiment: optInOnlyExperiments.agentDashboard,
              showTerminalAttentionExperiment: optInOnlyExperiments.terminalAttention,
              isLinearConnected,
              accountSelfDeleteAvailable,
              mcpServersAvailable,
              repos,
              bots,
              projectGroups,
              projectGrouping: {
                projects: projectHostSetupProjection.projects,
                projectHostSetups: projectHostSetupProjection.setups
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
      isRexTerminalHost,
      botsEnabled,
      hostQueuesMessages,
      typedChatPermissions,
      managedBrowserCreationEnabled,
      mobileEmulatorCreationEnabled,
      showWorkspaceCardLayout,
      worktreeCardStyleInSettings,
      floatingWorkspaceInSettings,
      floatingWorkspaceShortcutsActive,
      optInOnlyExperiments.agentDashboard,
      optInOnlyExperiments.terminalAttention,
      isLinearConnected,
      accountSelfDeleteAvailable,
      mcpServersAvailable,
      repos,
      bots,
      projectGroups,
      projectHostSetupProjection,
      languageRevision,
      t,
      enabled
    ]
  )
}
