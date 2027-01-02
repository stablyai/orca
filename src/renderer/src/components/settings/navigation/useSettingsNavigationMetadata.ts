import { isSettingsFileActive } from '#shared/settings/settings-file/settings-file-types'
import { shallow } from '@/store/shallow'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '#shared/execution-host/execution-host-registry'
import { getProjectGroupingSettings } from '#shared/project/grouping/project-grouping-settings'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import {
  useAppStoreWithHostStatuses,
  useRuntimeHostStatusSelector
} from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useSupportedGroupHookSettings } from '../repository/hooks/use-supported-group-hook-settings'
import { useMemo, useSyncExternalStore } from 'react'
import { recomputeOn } from '@/lib/recompute-on'
import {
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { isMacUserAgent, isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { useLinearProviderConnected } from '@/lib/work-items/linear/useLinearProviderConnected'
import { getClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useSettingsNavigationWindowsHost } from './use-settings-navigation-windows-host'
import { useWindowsTerminalCapabilityOwnerKey } from '../../../runtime/hosts/capabilities/useWindowsTerminalCapabilityOwnerKey'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { wslHostDistroForTarget } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { useAppStore } from '@/store/index'
import {
  useAppStoreFields,
  useAppStoreFieldsWhen,
  useAppStoreKey
} from '@/store/use-app-store-keys'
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
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { useBotsToChange } from '@/lib/bots/use-bot-member-limit'
import { botSettingsKey } from '@/lib/bots/settings/bot-settings-place'
import { botIdFromSettingsSectionId } from '../bots/bot-settings-section-ids'
import { needsPromptHistory } from '@/components/native-chat/prompt-history/prompt-history-offer'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { usePluginIconThemeStore } from '@/store/plugins/appearance/plugin-icon-themes'
import { useMcpServersAvailable } from './use-mcp-servers-available'
import {
  getOptInOnlyExperimentVisibility,
  type OptInOnlyExperimentVisibility
} from '../advanced/experimental-search'
import { isOrcaAccountSelfDeleteAvailable } from '#shared/orca-profiles/account-deletion'
import { getOrcaCloudTeamCapabilities } from '#shared/orca-profiles/orca-cloud-team-policy'
import { isUpdateDelaySettingVisible } from '../updates/updates-search'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { resolveLocalAccountRuntimeTarget } from '#shared/agent-accounts/local-account-runtime'
import { isKimiApiVisible } from '../accounts/accounts-kimi-api-search'
import { useUpdatesGroupSearchOptions } from '../updates/use-updates-group-search-options'
import { isZcodeCliSetupVisible } from '../agents/launch/zcode-cli-setup-search'
import { isLocalNotificationsPaneVisible } from '../notifications/notifications-search'
import { isFloatingWorkspaceInSettings } from '#shared/settings/floating-workspace-cohort'
import { isWorkspaceBoardAvailable } from '#shared/settings/workspace-board-availability'
import { selectFloatingWorkspaceShortcutsActive } from '../../../store/slices/keybindings/floating-workspace-shortcuts-selector'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsNavSection } from '@/components/settings/navigation/settings-navigation-types'
import { buildSettingsNavigationMetadata } from './build-settings-navigation-metadata'

const NO_SETTINGS_NAV_SECTIONS: SettingsNavSection[] = []

/** `pickedHost`: Settings' own host picker, which can show MCP servers on a host the default isn't.
 *  `optInOnlyExperimentRows`, `sidebarAppearanceRow`: the Settings page's per-visit rows; elsewhere the live settings decide.
 *  `openSectionId`: the page Settings shows. */
export function useSettingsNavigationMetadata(
  pickedHost?: RuntimeClientTarget,
  enabled = true,
  optInOnlyExperimentRows?: OptInOnlyExperimentVisibility,
  sidebarAppearanceRow?: boolean,
  openSectionId?: string,
  nativeAccounts = false
): SettingsNavSection[] {
  const t = useTranslate()
  // The locale subscription must also invalidate the memo or labels retain the previous language.
  const languageRevision = useUiLanguageRevision()
  const projectGroups = useSupportedGroupHookSettings()
  const repos = useUserManagedRepos()
  const botsEnabled = useBotsEnabled()
  const listedBots = useBots(botsEnabled)
  const botsToChange = useBotsToChange(listedBots)
  // A page that is open stays, to say that its bot can't be changed any more.
  const openBotKey = openSectionId ? botIdFromSettingsSectionId(openSectionId) : null
  const bots = useMemo(
    () =>
      listedBots.filter((bot) => botsToChange.includes(bot) || botSettingsKey(bot) === openBotKey),
    [botsToChange, listedBots, openBotKey]
  )
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const settings = useAppStoreKey('settings')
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
  const showPluginIconTheme = usePluginIconThemeStore((state) => state.entries.length > 0)
  const worktreeCardStyleInSettings = isWorktreeCardStyleInSettings(settings)
  const sidebarAppearanceInSettings =
    sidebarAppearanceRow ?? settings?.leftSidebarAppearanceMode === 'tinted'
  const floatingWorkspaceInSettings = isFloatingWorkspaceInSettings(settings)
  const groupingSettings = getProjectGroupingSettings(settings)
  const floatingWorkspaceShortcutsActive = useAppStore(selectFloatingWorkspaceShortcutsActive)
  const skillsPageAvailable = settings?.skillsPageAvailable === true
  const workspaceBoardAvailable = isWorkspaceBoardAvailable(settings)
  const showPromptHistory = needsPromptHistory(settings)
  const typedChatPermissions = useChatSettingsOwnPermissions()
  const hostQueuesMessages = useStructuredAgentSessionHostQueuesMessages({ kind: 'local' })
  const isMac = isMacUserAgent()
  const isWindows = isWindowsUserAgent()
  const isWebClient = isWebClientLocation()
  const isLinearConnected = useLinearProviderConnected()
  const accountSelfDeleteAvailable = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) =>
      !isWebClient && isOrcaAccountSelfDeleteAvailable(orcaProfileAuthStatus)
  )
  const defaultWorktreeHostAvailable = useAppStoreFields(
    ['runtimeEnvironments', 'sshTargetLabels', 'settings'],
    (state) =>
      hasDefaultWorktreeHostChoice({
        runtimeEnvironments: state.runtimeEnvironments,
        sshTargetLabels: state.sshTargetLabels,
        defaultWorktreeHostId: state.settings?.defaultWorktreeHostId
      })
  )
  // Why: navigation is shared with the palette, which has no host picker.
  const runtimeTarget = defaultScopeHost(settings)
  const promptCacheTimerEnabled = settings?.promptCacheTimerEnabled === true
  const showZcodeCliSetup = useAppStoreKey('runtimeEnvironments', (fieldValue) =>
    isZcodeCliSetupVisible({
      isWebClient,
      pickedHost,
      defaultHost: runtimeTarget,
      runtimeEnvironments: fieldValue
    })
  )
  const showAutomaticAccountSwitching = useAppStoreKey(
    'runtimeEnvironments',
    (fieldValue) => !wslHostDistroForTarget(pickedHost ?? runtimeTarget, fieldValue)
  )
  const browserHost = useAppStoreKey('browserSessionHostIdOverride')
  // A removed host falls back to the default even before Browser settings mounts.
  const checkOverride =
    enabled &&
    runtimeTarget.kind === 'local' &&
    browserHost !== null &&
    browserHost !== LOCAL_EXECUTION_HOST_ID
  const override = checkOverride ? parseExecutionHostId(browserHost) : null
  const listedByStatus = useRuntimeHostStatusSelector(
    override?.kind === 'runtime' ? override.environmentId : null,
    (entry) => !!entry && !entry.snapshot?.sharedHost
  )
  const browserCatalog = useAppStoreFieldsWhen(
    checkOverride && !listedByStatus,
    ['repos', 'runtimeEnvironments', 'sshTargetLabels'],
    (fields) => fields,
    null
  )
  const relay = useSyncExternalStore(subscribeRelayedWslHosts, () =>
    browserCatalog ? relayedWslHostOf(browserHost) : null
  )
  const showLocalBrowserSettings = useMemo(() => {
    if (browserCatalog) {
      return recomputeOn(
        [relay],
        () =>
          !buildExecutionHostRegistry({ ...browserCatalog, settings: null }).some(
            (host) => host.id === browserHost
          )
      )
    }
    return browserHost ? browserHost === LOCAL_EXECUTION_HOST_ID : runtimeTarget.kind === 'local'
  }, [browserCatalog, browserHost, relay, runtimeTarget.kind])
  const showLocalNotifications = isLocalNotificationsPaneVisible({
    isWebClient,
    pickedHost,
    defaultHost: runtimeTarget
  })
  const showUpdateDelay = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], (state) =>
    isUpdateDelaySettingVisible(
      state.settings,
      getOrcaCloudTeamCapabilities(state.orcaProfileAuthStatus)?.teamPolicy
    )
  )
  const showSettingsFile = isSettingsFileActive(settings?.settingsFileState)
  const {
    includeUpdatesHeading: showUpdatesHeading,
    includeRemoteServerUpdates: showRemoteServerUpdates,
    selfUpdatingServerLabel
  } = useUpdatesGroupSearchOptions(pickedHost ?? runtimeTarget)
  const mcpServersAvailable = useMcpServersAvailable(
    isWebClient ? { kind: 'local' } : runtimeTarget,
    isWebClient ? undefined : pickedHost
  )
  const { isLocalWindowsHost, isWindowsTerminalHost } = useSettingsNavigationWindowsHost({
    isWindows,
    isWebClient,
    runtimeTarget,
    windowsTerminalCapabilityOwnerKey: useWindowsTerminalCapabilityOwnerKey(
      settings?.activeRuntimeEnvironmentId
    )
  })

  // A WSL environment maps to a local owner but always uses the distro, never the desktop.
  const showKimiApi = isKimiApiVisible(
    pickedHost ?? runtimeTarget,
    nativeAccounts ||
      !isLocalWindowsHost ||
      (!!settings &&
        resolveLocalAccountRuntimeTarget(settings, getRendererAppPlatform()).runtime === 'host')
  )
  const agentsVersion = useHostStructuredAgentsVersion()

  return useMemo(
    () =>
      enabled
        ? recomputeOn([agentsVersion], () =>
            buildSettingsNavigationMetadata(
              {
                isMac,
                isWindows,
                isLocalWindowsHost,
                isWindowsTerminalHost,
                isWebClient,
                botsEnabled,
                hostQueuesMessages,
                typedChatPermissions,
                showPromptHistory,
                managedBrowserCreationEnabled,
                mobileEmulatorCreationEnabled,
                showWorkspaceCardLayout,
                showPluginIconTheme,
                worktreeCardStyleInSettings,
                sidebarAppearanceInSettings,
                floatingWorkspaceInSettings,
                floatingWorkspaceShortcutsActive,
                workspaceBoardAvailable,
                skillsPageAvailable,
                isDev: import.meta.env.DEV,
                showAgentDashboardExperiment: optInOnlyExperiments.agentDashboard,
                isLinearConnected,
                accountSelfDeleteAvailable,
                mcpServersAvailable,
                defaultWorktreeHostAvailable,
                promptCacheTimerEnabled,
                showZcodeCliSetup,
                showKimiApi,
                showAutomaticAccountSwitching,
                showLocalNotifications,
                showLocalBrowserSettings,
                showUpdateDelay,
                showSettingsFile,
                showRemoteServerUpdates,
                showUpdatesHeading,
                selfUpdatingServerLabel,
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
          )
        : NO_SETTINGS_NAV_SECTIONS,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() inside buildSettingsNavigationMetadata reads the UI language and catalogs implicitly.
    [
      agentsVersion,
      isMac,
      isWindows,
      isLocalWindowsHost,
      isWindowsTerminalHost,
      isWebClient,
      botsEnabled,
      hostQueuesMessages,
      typedChatPermissions,
      showPromptHistory,
      managedBrowserCreationEnabled,
      mobileEmulatorCreationEnabled,
      showWorkspaceCardLayout,
      showPluginIconTheme,
      worktreeCardStyleInSettings,
      sidebarAppearanceInSettings,
      floatingWorkspaceInSettings,
      floatingWorkspaceShortcutsActive,
      workspaceBoardAvailable,
      skillsPageAvailable,
      optInOnlyExperiments.agentDashboard,
      isLinearConnected,
      accountSelfDeleteAvailable,
      mcpServersAvailable,
      defaultWorktreeHostAvailable,
      promptCacheTimerEnabled,
      showZcodeCliSetup,
      showKimiApi,
      showAutomaticAccountSwitching,
      showLocalNotifications,
      showLocalBrowserSettings,
      showUpdateDelay,
      showSettingsFile,
      showRemoteServerUpdates,
      showUpdatesHeading,
      selfUpdatingServerLabel,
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
