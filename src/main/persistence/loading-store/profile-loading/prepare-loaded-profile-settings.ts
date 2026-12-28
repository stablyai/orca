import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import { deriveGlobalWindowsRuntimeDefaultFromLegacySettings } from '../../../../shared/execution-host/project-runtime-legacy-migration'
import { normalizeTaskProviderSettings } from '../../../../shared/work-items/task-providers'
import { normalizeAutoRenameBranchFromWorkDefaultOn } from '../../../../shared/source-control/ai/settings/auto-rename-branch-from-work-settings'
import { normalizePluginSystemEnabledDefaultOn } from '../../../../shared/plugins/plugin-system-settings'
import { migrateNestedWorkerMaxDepthDefault } from '../../../../shared/orchestration/workers/nested-worker-depth'
import {
  addMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddresses
} from '../../../../shared/remote-runtime/pairing/mobile-pairing-custom-address'
import { normalizeSourceControlGroupOrder } from '../../../../shared/source-control/listing/source-control-group-order'
import { normalizeProjectGroups } from '../../../../shared/project/groups/project-groups'
import { normalizeDisabledTuiAgents } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { hasUnsupportedTuiAgentArgs } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { normalizeTerminalCursorStyleDefault } from '../../../../shared/terminal/appearance/terminal-cursor-style-settings'
import { normalizeTerminalLineHeight } from '../../../../shared/terminal/appearance/terminal-line-height-settings'
import { migratePortugueseUiLanguageOnLoad } from '#shared/settings/portuguese-ui-language-migration'
import { migrateAgentYoloDefaults } from '../../applying-settings/terminal-settings-migrations'
import { hasTypedAgentPermission } from '../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { migrateAgentPermissionChoice } from '../../../../shared/agent-launch/permissions/tui-agent-permission-lift'
import {
  normalizeLoadedOnboardingState,
  normalizeNotificationSettings,
  persistedNotificationSettingsRepaired
} from '../../applying-settings/onboarding-normalization'

export type PreparedLoadedProfileSettings = {
  migratedPortugueseUiLanguage: Pick<
    GlobalSettings,
    'uiLanguage' | 'uiLanguagePortugueseMigrationApplied'
  >
  migratedExperimentalActivity: GlobalSettings['experimentalActivity']
  migratedAutoRenameBranchFromWork: Pick<
    GlobalSettings,
    'autoRenameBranchFromWork' | 'autoRenameBranchFromWorkDefaultedOn'
  >
  migratedPluginSystemEnabled: ReturnType<typeof normalizePluginSystemEnabledDefaultOn>
  migratedNestedWorkerMaxDepth: ReturnType<typeof migrateNestedWorkerMaxDepthDefault>
  migratedTerminalCursorStyle: Pick<
    GlobalSettings,
    'terminalCursorStyle' | 'terminalCursorStyleDefaultedToBlock'
  >
  migratedTerminalLineHeight: GlobalSettings['terminalLineHeight']
  terminalRightClickToPasteDefaultedForPlatform: boolean
  taskProviderSettings: Pick<GlobalSettings, 'defaultTaskSource' | 'visibleTaskProviders'>
  primarySelectionDefaultedForLinux: boolean
  primarySelectionDefaultedForTerminalDefaults: boolean
  migratePrimarySelectionPlatformDefault: boolean
  stampPrimarySelectionTerminalDefaults: boolean
  migratedDisabledTuiAgents: GlobalSettings['disabledTuiAgents']
  migratedAgentYoloDefaults: Pick<
    GlobalSettings,
    'agentDefaultArgs' | 'agentDefaultEnv' | 'agentYoloDefaultsMigrated'
  >
  migratedAgentPermission: ReturnType<typeof migrateAgentPermissionChoice>
  migratedWindowsRuntimeDefault: GlobalSettings['localWindowsRuntimeDefault']
  migratedLocalAccountRuntime: GlobalSettings['localAccountRuntime']
  loadedCompactWorktreeCards: boolean
  mobilePairingCustomAddress: GlobalSettings['mobilePairingCustomAddress']
  mobilePairingCustomAddresses: GlobalSettings['mobilePairingCustomAddresses']
  normalizedNotifications: GlobalSettings['notifications']
  normalizedSourceControlGroupOrder: GlobalSettings['sourceControlGroupOrder']
  normalizedOnboarding: PersistedState['onboarding']
  normalizedProjectGroups: ProjectGroup[]
}

type SavedSettings = GlobalSettings | undefined

/** Stamps of migrations that run once; a profile missing any of them is saved with it set. */
const ONE_SHOT_SETTING_STAMPS = [
  'uiLanguagePortugueseMigrationApplied',
  'pluginSystemDefaultedOn',
  'experimentalWslHostsDefaultedOn',
  'nativeChatAutoContinueAfterUsageLimitDefaultedOn',
  'nestedWorkerMaxDepthDefaultedToFour',
  'terminalCursorStyleDefaultedToBlock',
  'terminalRightClickToPasteDefaultedForPlatform',
  'visibleTaskProvidersDefaultedForJira',
  'visibleTaskProvidersDefaultedForLocal',
  'claudeAgentTeamsDefaultDisabledMigrated',
  'agentYoloDefaultsMigrated',
  'localAccountRuntimeDefaultedToAutoForAllUsers',
  'autoRenameBranchFromWorkDefaultedOn'
] as const satisfies readonly (keyof GlobalSettings)[]

const lacksOneShotStamp = (settings: SavedSettings) =>
  ONE_SHOT_SETTING_STAMPS.some((stamp) => settings?.[stamp] !== true)

function migrateTaskProviders(
  settings: SavedSettings
): PreparedLoadedProfileSettings['taskProviderSettings'] {
  const saved = normalizeTaskProviderSettings({
    visibleTaskProviders: settings?.visibleTaskProviders,
    defaultTaskSource: settings?.defaultTaskSource
  })
  const added = [
    ...(settings?.visibleTaskProvidersDefaultedForJira === true ? [] : (['jira'] as const)),
    ...(settings?.visibleTaskProvidersDefaultedForLocal === true ? [] : (['local'] as const))
  ].filter((provider) => !saved.visibleTaskProviders.includes(provider))
  return normalizeTaskProviderSettings({
    visibleTaskProviders: [...saved.visibleTaskProviders, ...added],
    defaultTaskSource: saved.defaultTaskSource
  })
}

function planPrimarySelectionMigration(settings: SavedSettings, defaults: GlobalSettings) {
  const primarySelectionDefaultedForLinux =
    settings?.primarySelectionMiddleClickPasteDefaultedForLinux === true
  const primarySelectionDefaultedForTerminalDefaults =
    settings?.primarySelectionMiddleClickPasteDefaultedForTerminalDefaults === true
  const stampPrimarySelectionTerminalDefaults =
    defaults.primarySelectionMiddleClickPaste === true &&
    !primarySelectionDefaultedForTerminalDefaults
  return {
    primarySelectionDefaultedForLinux,
    primarySelectionDefaultedForTerminalDefaults,
    migratePrimarySelectionPlatformDefault:
      stampPrimarySelectionTerminalDefaults &&
      !(process.platform === 'linux' && primarySelectionDefaultedForLinux),
    stampPrimarySelectionTerminalDefaults
  }
}

function migrateDisabledTuiAgents(settings: SavedSettings): GlobalSettings['disabledTuiAgents'] {
  const disabled = normalizeDisabledTuiAgents(settings?.disabledTuiAgents)
  const disablesAgentTeams =
    settings?.claudeAgentTeamsDefaultDisabledMigrated !== true &&
    !disabled.includes('claude-agent-teams')
  return disablesAgentTeams ? [...disabled, 'claude-agent-teams'] : disabled
}

/** Replaces the ambiguous legacy host default once so WSL users follow their selected runtime. */
function migrateLocalAccountRuntime(
  settings: SavedSettings,
  defaults: GlobalSettings
): GlobalSettings['localAccountRuntime'] {
  if (settings?.localAccountRuntimeDefaultedToAutoForAllUsers === true) {
    return settings.localAccountRuntime ?? defaults.localAccountRuntime
  }
  return settings?.localAccountRuntime === 'wsl' ? 'wsl' : 'auto'
}

function agentPermissionNeedsSave(
  settings: SavedSettings,
  yoloDefaults: PreparedLoadedProfileSettings['migratedAgentYoloDefaults'],
  permission: PreparedLoadedProfileSettings['migratedAgentPermission']
): boolean {
  return (
    !hasTypedAgentPermission(settings) ||
    settings?.agentLaunchChoices === undefined ||
    JSON.stringify(settings.agentLaunchChoices) !== JSON.stringify(permission.agentLaunchChoices) ||
    settings.agentDefaultArgs?.devin !== yoloDefaults.agentDefaultArgs?.devin ||
    hasUnsupportedTuiAgentArgs('opencode', settings.agentDefaultArgs?.opencode) ||
    hasUnsupportedTuiAgentArgs('kilo', settings.agentDefaultArgs?.kilo)
  )
}

function normalizeMobilePairingAddresses(settings: SavedSettings) {
  const mobilePairingCustomAddress = normalizeMobilePairingCustomAddress(
    settings?.mobilePairingCustomAddress
  )
  const saved = normalizeMobilePairingCustomAddresses(settings?.mobilePairingCustomAddresses)
  return {
    mobilePairingCustomAddress,
    mobilePairingCustomAddresses: mobilePairingCustomAddress
      ? addMobilePairingCustomAddress(saved, mobilePairingCustomAddress)
      : saved
  }
}

/** Whether a saved value the normalizer rejected must be replaced on disk; an absent one need not be. */
const savedValueRepaired = (saved: unknown, normalized: unknown) =>
  saved !== undefined && saved !== normalized

function mobilePairingAddressesNeedSave(
  settings: SavedSettings,
  {
    mobilePairingCustomAddress,
    mobilePairingCustomAddresses
  }: ReturnType<typeof normalizeMobilePairingAddresses>
): boolean {
  if (savedValueRepaired(settings?.mobilePairingCustomAddress, mobilePairingCustomAddress)) {
    return true
  }
  const saved = settings?.mobilePairingCustomAddresses
  if (saved === undefined && mobilePairingCustomAddress === null) {
    return false
  }
  return !(
    Array.isArray(saved) &&
    saved.length === mobilePairingCustomAddresses.length &&
    saved.every((address, index) => address === mobilePairingCustomAddresses[index])
  )
}

export function prepareLoadedProfileSettings(
  parsed: PersistedState,
  defaults: PersistedState,
  markNeedsSave: () => void
): PreparedLoadedProfileSettings {
  const settings: SavedSettings = parsed.settings
  const migratedPortugueseUiLanguage = migratePortugueseUiLanguageOnLoad(settings)
  const migratedTerminalCursorStyle = normalizeTerminalCursorStyleDefault(settings)
  const migratedTerminalLineHeight = normalizeTerminalLineHeight(settings?.terminalLineHeight)
  const primarySelection = planPrimarySelectionMigration(settings, defaults.settings)
  const migratedAgentYoloDefaults = migrateAgentYoloDefaults(settings)
  const migratedAgentPermission = migrateAgentPermissionChoice(
    {
      ...migratedAgentYoloDefaults,
      agentLaunchChoices: settings?.agentLaunchChoices,
      agentPermissionDefault: settings?.agentPermissionDefault,
      agentPermissionOverrides: settings?.agentPermissionOverrides
    },
    process.platform
  )
  const migratedWindowsRuntimeDefault =
    settings?.localWindowsRuntimeDefault === undefined
      ? deriveGlobalWindowsRuntimeDefaultFromLegacySettings(settings).defaultRuntime
      : settings.localWindowsRuntimeDefault
  const mobilePairingAddresses = normalizeMobilePairingAddresses(settings)
  const normalizedNotifications = normalizeNotificationSettings(settings?.notifications)
  const normalizedSourceControlGroupOrder = normalizeSourceControlGroupOrder(
    settings?.sourceControlGroupOrder
  )
  if (
    lacksOneShotStamp(settings) ||
    !parsed.onboarding ||
    settings?.uiLanguage !== migratedPortugueseUiLanguage.uiLanguage ||
    settings?.terminalCursorStyle !== migratedTerminalCursorStyle.terminalCursorStyle ||
    savedValueRepaired(settings?.terminalLineHeight, migratedTerminalLineHeight) ||
    primarySelection.stampPrimarySelectionTerminalDefaults ||
    agentPermissionNeedsSave(settings, migratedAgentYoloDefaults, migratedAgentPermission) ||
    (settings?.localWindowsRuntimeDefault === undefined &&
      migratedWindowsRuntimeDefault.kind === 'wsl') ||
    mobilePairingAddressesNeedSave(settings, mobilePairingAddresses) ||
    // Persist repaired notification fields so bad disk values do not recur on launch.
    persistedNotificationSettingsRepaired(settings?.notifications, normalizedNotifications) ||
    savedValueRepaired(settings?.sourceControlGroupOrder, normalizedSourceControlGroupOrder)
  ) {
    markNeedsSave()
  }
  return {
    migratedPortugueseUiLanguage,
    // Preserve the pre-graduation Agents-tab rollout boundary.
    migratedExperimentalActivity:
      settings?.experimentalActivityDefaultedOffForAllUsers === true
        ? (settings.experimentalActivity ?? false)
        : false,
    // Migrate default-on once so subsequent opt-outs survive.
    migratedAutoRenameBranchFromWork: normalizeAutoRenameBranchFromWorkDefaultOn(settings),
    migratedPluginSystemEnabled: normalizePluginSystemEnabledDefaultOn(settings),
    migratedNestedWorkerMaxDepth: migrateNestedWorkerMaxDepthDefault(settings),
    migratedTerminalCursorStyle,
    migratedTerminalLineHeight,
    terminalRightClickToPasteDefaultedForPlatform:
      settings?.terminalRightClickToPasteDefaultedForPlatform === true,
    taskProviderSettings: migrateTaskProviders(settings),
    ...primarySelection,
    migratedDisabledTuiAgents: migrateDisabledTuiAgents(settings),
    migratedAgentYoloDefaults,
    migratedAgentPermission,
    migratedWindowsRuntimeDefault,
    migratedLocalAccountRuntime: migrateLocalAccountRuntime(settings, defaults.settings),
    loadedCompactWorktreeCards:
      settings?.compactWorktreeCards ??
      settings?.experimentalCompactWorktreeCards ??
      defaults.settings.compactWorktreeCards,
    ...mobilePairingAddresses,
    normalizedNotifications,
    normalizedSourceControlGroupOrder,
    normalizedOnboarding: normalizeLoadedOnboardingState(parsed.onboarding, defaults.onboarding),
    normalizedProjectGroups: normalizeProjectGroups(parsed.projectGroups)
  }
}
