import { win32 } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { withoutWin32Namespace } from '../../filesystem/win32-namespaced-project-path'
import { applySidebarIntroUpdate } from '../../../shared/settings/sidebar-sections-intro'
import { publishSettingsUpdate } from './settings-update-effects'
import { legacyChatPermissionWrite } from './legacy-chat-permission-write'
import { stampDefaultOnMigrationGuards } from './default-on-migration-guards'
import { normalizeNativeChatAppearanceSettings } from '../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { normalizeDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import {
  normalizeAgentDefaultSurface,
  normalizeNativeChatProviderChoices
} from '../../../shared/native-chat/settings/native-chat-providers'
import { resolveNestedWorkerMaxDepth } from '../../../shared/orchestration/workers/nested-worker-depth'
import { sanitizeAgentLaunchProfileUpdates } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { normalizeTerminalQuickCommands } from '../../../shared/terminal/quick-commands/terminal-quick-commands'
import { assertTerminalQuickCommandsStorable } from '../../../shared/terminal/quick-commands/terminal-quick-command-prompt-limit'
import { normalizeTerminalCustomThemes } from '../../../shared/terminal-themes/terminal-custom-themes'
import { normalizePluginOwnedSettings } from '../../../shared/plugins/capabilities/plugin-owned-settings'
import { legacyMatchTerminalSidebarWrite } from '../../../shared/plugins/appearance/plugin-theme-settings'
import { normalizeTerminalDefaultShell } from '../../../shared/shell/launch/terminal-default-shell'
import { normalizeTerminalCursorStyleDefault } from '../../../shared/terminal/appearance/terminal-cursor-style-settings'
import { normalizeDesktopTerminalScrollbackRows } from '../../../shared/terminal/replay/terminal-scrollback-policy'
import { normalizeTerminalMinimumContrastRatio } from '../../../shared/terminal-themes/terminal-minimum-contrast-settings'
import { normalizeTaskProviderSettings } from '../../../shared/work-items/task-providers'
import { normalizeOpenInApplications } from '../../../shared/editor/launch/open-in-applications'
import { normalizeTerminalShortcutPolicy } from '../../../shared/keybindings/effective'
import { normalizeSourceControlGroupOrder } from '../../../shared/source-control/listing/source-control-group-order'
import { normalizeAppIconId } from '../../../shared/app-lifecycle/identity/app-icon'
import { normalizeUiLanguage } from '../../../shared/i18n/ui-language'
import { normalizeWorktreeVisibilityDefaults } from '../../../shared/worktree/visibility/external-worktree-visibility'
import { normalizePRBotAuthorOverrides } from '../../../shared/source-control/review-comments/pr-bot-author-overrides'
import { normalizeMachineName } from '../../../shared/remote-runtime/host-metadata/machine-name'
import { mergeWorkspaceCleanupRulesInput } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  addMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddresses
} from '../../../shared/remote-runtime/pairing/mobile-pairing-custom-address'
import type { ProtectedSecretPersistence } from '../../credentials/protected-secret-persistence'
import { normalizeNotificationSettings } from './onboarding-normalization'
import { reconcileSourceControlSettingsUpdate } from './source-control-settings'
import {
  buildWorkspaceDirHistoryForUpdate,
  normalizeWorkspaceDirSetting,
  stripRetiredGlobalSettings
} from './terminal-settings-migrations'
import { chatHistoryDeletionUpdates } from '../../../shared/settings/workspace-chat-history-settings'
import { applyProviderAccountOrderUpdate } from './provider-account-order-update'
import { applyAutomaticAccountSwitchSettingsUpdate } from './automatic-account-switch-settings-update'

export type SettingsMutationOperations = {
  state: PersistedState
  bumpLocalWorktreeScanGeneration: (repoId: string) => void
  removeRetainedBlob: ProtectedSecretPersistence['removeRetainedBlob']
  scheduleSave: () => void
  notifySettingsChanged: (updates: Partial<GlobalSettings>, originWebContentsId?: number) => void
}

// Ordinary Win32 paths can alias names with trailing dots or spaces. Explicit namespaces are literal.
function installComparisonPath(directory: string): string {
  const plain = withoutWin32Namespace(directory)
  if (plain !== directory) {
    return plain
  }
  // Resolve the current drive and any dot segments before trimming individual names.
  return win32
    .resolve(directory)
    .split('\\')
    .map((part) => {
      let end = part.length
      while (end > 0 && (part[end - 1] === '.' || part[end - 1] === ' ')) {
        end--
      }
      return part.slice(0, end)
    })
    .join('\\')
}

// Windows updates replace the installation tree. The desktop backend can run from a separate exe.
function assertWorkspaceOutsideInstall(directory: string): void {
  if (process.platform !== 'win32' || !win32.isAbsolute(directory) || !hasAppEnvironment()) {
    return
  }
  const app = getAppEnvironment()
  if (!app.isPackaged()) {
    return
  }
  const bundle = win32.normalize(withoutWin32Namespace(app.getAppPath()))
  if (!bundle.toLowerCase().endsWith('\\resources\\app.asar')) {
    return
  }
  const install = installComparisonPath(win32.dirname(win32.dirname(bundle)))
  if (
    install !== win32.parse(install).root &&
    isPathInsideOrEqual(install, installComparisonPath(directory))
  ) {
    throw new Error(
      "Choose a workspace directory outside Orca's installation folder. Updates replace its contents."
    )
  }
}

export function updateSettings(
  operations: SettingsMutationOperations,
  updates: Partial<GlobalSettings>,
  options: { notifyListeners?: boolean; originWebContentsId?: number } = {}
): GlobalSettings {
  const sanitizedUpdates = normalizeWorkspaceDirSetting(stripRetiredGlobalSettings(updates))
  const { workspaceDir } = sanitizedUpdates
  if (workspaceDir && workspaceDir !== operations.state.settings.workspaceDir) {
    assertWorkspaceOutsideInstall(workspaceDir)
  }
  applySidebarIntroUpdate(operations.state.settings, sanitizedUpdates)
  applyProviderAccountOrderUpdate(operations.state.settings, sanitizedUpdates)
  applyAutomaticAccountSwitchSettingsUpdate(operations.state.settings, updates, sanitizedUpdates)
  if (
    Object.keys(updates).length === 1 &&
    (('providerAccountOrder' in updates && sanitizedUpdates.providerAccountOrder === undefined) ||
      ('pausedAccounts' in updates && sanitizedUpdates.pausedAccounts === undefined))
  ) {
    return operations.state.settings
  }
  Object.assign(sanitizedUpdates, chatHistoryDeletionUpdates(operations.state.settings, updates))
  const linkBehavior = updates.terminalLinkClickBehavior
  if (linkBehavior === 'actions' || linkBehavior === 'open' || linkBehavior === 'none') {
    // Loaded defaults are ambiguous; synchronize the legacy switch only on an explicit write.
    sanitizedUpdates.terminalLinkActionPopoverEnabled = linkBehavior === 'actions'
  }
  const windowMaterial = updates.windowMaterial
  if (windowMaterial === 'off' || windowMaterial === 'translucent' || windowMaterial === 'blur') {
    // Every writer (settings, Ghostty import) mirrors the legacy switch an older Orca reads after rollback.
    sanitizedUpdates.windowBackgroundBlur = windowMaterial !== 'off'
  }
  // Normalize at the store boundary so every writer rejects truthy non-booleans.
  if ('keepScreenOn' in updates) {
    sanitizedUpdates.keepScreenOn = updates.keepScreenOn === true
  }
  if ('minimizeToTrayOnClose' in updates) {
    sanitizedUpdates.minimizeToTrayOnClose = updates.minimizeToTrayOnClose === true
  }
  if ('showMenuBarIcon' in updates) {
    sanitizedUpdates.showMenuBarIcon = updates.showMenuBarIcon === true
  }
  if ('linuxTilingWindowMode' in updates) {
    sanitizedUpdates.linuxTilingWindowMode = updates.linuxTilingWindowMode === true
  }
  if ('artifactSharingEnabled' in updates) {
    sanitizedUpdates.artifactSharingEnabled = updates.artifactSharingEnabled === true
  }
  if ('agentSkillSharingEnabled' in updates) {
    sanitizedUpdates.agentSkillSharingEnabled = updates.agentSkillSharingEnabled === true
  }
  if ('experimentalAppRail' in updates) {
    sanitizedUpdates.experimentalAppRail = updates.experimentalAppRail === true
    if (!sanitizedUpdates.experimentalAppRail) {
      sanitizedUpdates.experimentalActivityCenter = false
    }
  }
  if ('appRailAutoHide' in updates) {
    sanitizedUpdates.appRailAutoHide = updates.appRailAutoHide === true
  }
  if ('experimentalActivityCenter' in updates) {
    const railEnabled =
      'experimentalAppRail' in sanitizedUpdates
        ? sanitizedUpdates.experimentalAppRail
        : operations.state.settings.experimentalAppRail === true
    sanitizedUpdates.experimentalActivityCenter =
      updates.experimentalActivityCenter === true && railEnabled
  }
  if ('nestedWorkerMaxDepth' in updates) {
    sanitizedUpdates.nestedWorkerMaxDepth = resolveNestedWorkerMaxDepth({
      nestedWorkerMaxDepth: updates.nestedWorkerMaxDepth
    })
  }
  if ('nativeChatAppearance' in updates) {
    sanitizedUpdates.nativeChatAppearance = normalizeNativeChatAppearanceSettings(
      updates.nativeChatAppearance
    )
  }
  if ('disabledTuiAgents' in updates) {
    sanitizedUpdates.disabledTuiAgents = normalizeDisabledTuiAgents(updates.disabledTuiAgents)
  }
  if ('agentDefaultSurface' in updates) {
    sanitizedUpdates.agentDefaultSurface = normalizeAgentDefaultSurface(updates.agentDefaultSurface)
  }
  if ('nativeChatProviders' in updates) {
    sanitizedUpdates.nativeChatProviders = normalizeNativeChatProviderChoices(
      updates.nativeChatProviders
    )
  }
  if ('worktreeVisibilityDefaults' in updates) {
    sanitizedUpdates.worktreeVisibilityDefaults = {
      ...operations.state.settings.worktreeVisibilityDefaults,
      ...(normalizeWorktreeVisibilityDefaults(updates.worktreeVisibilityDefaults) ?? {
        external: 'hide'
      })
    }
  }
  if ('workspaceCleanupPolicy' in updates) {
    sanitizedUpdates.workspaceCleanupPolicy = mergeWorkspaceCleanupRulesInput(
      operations.state.settings.workspaceCleanupPolicy,
      updates.workspaceCleanupPolicy
    )
  }
  sanitizeAgentLaunchProfileUpdates(sanitizedUpdates, updates)
  if ('nativeChatPermissionMode' in updates || 'agentPermissionDefault' in updates) {
    Object.assign(
      sanitizedUpdates,
      legacyChatPermissionWrite(operations.state.settings, sanitizedUpdates)
    )
  }
  if ('terminalQuickCommands' in updates) {
    const terminalQuickCommands = normalizeTerminalQuickCommands(updates.terminalQuickCommands)
    assertTerminalQuickCommandsStorable(terminalQuickCommands)
    sanitizedUpdates.terminalQuickCommands = terminalQuickCommands
  }
  if ('terminalDefaultShell' in updates) {
    sanitizedUpdates.terminalDefaultShell = normalizeTerminalDefaultShell(
      updates.terminalDefaultShell
    )
  }
  if ('terminalCustomThemes' in updates) {
    sanitizedUpdates.terminalCustomThemes = normalizeTerminalCustomThemes(
      updates.terminalCustomThemes
    )
  }
  Object.assign(sanitizedUpdates, normalizePluginOwnedSettings(updates))
  Object.assign(
    sanitizedUpdates,
    legacyMatchTerminalSidebarWrite(operations.state.settings, sanitizedUpdates)
  )
  if ('terminalCursorStyle' in updates) {
    Object.assign(
      sanitizedUpdates,
      normalizeTerminalCursorStyleDefault(
        { terminalCursorStyle: updates.terminalCursorStyle },
        { preserveExplicitValue: true }
      )
    )
  }
  if ('terminalScrollbackRows' in updates) {
    sanitizedUpdates.terminalScrollbackRows = normalizeDesktopTerminalScrollbackRows(
      updates.terminalScrollbackRows
    )
  }
  // All writers pass here; preserve undefined as automatic and bound explicit xterm ratios.
  if ('terminalMinimumContrastRatio' in updates) {
    sanitizedUpdates.terminalMinimumContrastRatio = normalizeTerminalMinimumContrastRatio(
      updates.terminalMinimumContrastRatio
    )
  }
  if ('visibleTaskProviders' in updates || 'defaultTaskSource' in updates) {
    const taskProviderSettings = normalizeTaskProviderSettings({
      visibleTaskProviders:
        'visibleTaskProviders' in updates
          ? updates.visibleTaskProviders
          : operations.state.settings.visibleTaskProviders,
      defaultTaskSource:
        'defaultTaskSource' in updates
          ? updates.defaultTaskSource
          : operations.state.settings.defaultTaskSource
    })
    sanitizedUpdates.defaultTaskSource = taskProviderSettings.defaultTaskSource
    sanitizedUpdates.visibleTaskProviders = taskProviderSettings.visibleTaskProviders
    if ('visibleTaskProviders' in updates) {
      sanitizedUpdates.visibleTaskProvidersDefaultedForJira = true
    }
  }
  stampDefaultOnMigrationGuards(updates, sanitizedUpdates)
  if ('openInApplications' in updates) {
    sanitizedUpdates.openInApplications = normalizeOpenInApplications(updates.openInApplications)
  }
  if ('terminalShortcutPolicy' in updates) {
    sanitizedUpdates.terminalShortcutPolicy = normalizeTerminalShortcutPolicy(
      updates.terminalShortcutPolicy
    )
  }
  if ('sourceControlGroupOrder' in updates) {
    sanitizedUpdates.sourceControlGroupOrder = normalizeSourceControlGroupOrder(
      updates.sourceControlGroupOrder
    )
  }
  if ('appIcon' in updates) {
    sanitizedUpdates.appIcon = normalizeAppIconId(updates.appIcon)
  }
  if ('uiLanguage' in updates) {
    sanitizedUpdates.uiLanguage = normalizeUiLanguage(updates.uiLanguage)
  }
  if ('prBotAuthorOverrides' in updates) {
    sanitizedUpdates.prBotAuthorOverrides = normalizePRBotAuthorOverrides(
      updates.prBotAuthorOverrides
    )
  }
  if ('machineName' in updates) {
    sanitizedUpdates.machineName = normalizeMachineName(updates.machineName)
  }
  if ('mobilePairingCustomAddress' in updates) {
    sanitizedUpdates.mobilePairingCustomAddress = normalizeMobilePairingCustomAddress(
      updates.mobilePairingCustomAddress
    )
  }
  if ('mobilePairingCustomAddresses' in updates) {
    sanitizedUpdates.mobilePairingCustomAddresses = normalizeMobilePairingCustomAddresses(
      updates.mobilePairingCustomAddresses
    )
  }
  if (
    'mobilePairingCustomAddress' in sanitizedUpdates ||
    'mobilePairingCustomAddresses' in sanitizedUpdates
  ) {
    const mobilePairingCustomAddress =
      'mobilePairingCustomAddress' in sanitizedUpdates
        ? sanitizedUpdates.mobilePairingCustomAddress
        : operations.state.settings.mobilePairingCustomAddress
    if (mobilePairingCustomAddress) {
      sanitizedUpdates.mobilePairingCustomAddresses = addMobilePairingCustomAddress(
        sanitizedUpdates.mobilePairingCustomAddresses ??
          operations.state.settings.mobilePairingCustomAddresses ??
          [],
        mobilePairingCustomAddress
      )
    }
  }
  const historyWithPreviousLayout = buildWorkspaceDirHistoryForUpdate(
    operations.state.settings,
    sanitizedUpdates
  )
  if (historyWithPreviousLayout) {
    sanitizedUpdates.workspaceDirHistory = historyWithPreviousLayout
  }
  // Partial telemetry updates must preserve siblings such as installId.
  const mergedTelemetry =
    sanitizedUpdates.telemetry !== undefined
      ? { ...operations.state.settings.telemetry, ...sanitizedUpdates.telemetry }
      : operations.state.settings.telemetry
  reconcileSourceControlSettingsUpdate(operations.state.settings, sanitizedUpdates)
  const previousSettings = operations.state.settings
  operations.state.settings = {
    ...operations.state.settings,
    ...sanitizedUpdates,
    notifications: normalizeNotificationSettings({
      ...operations.state.settings.notifications,
      ...sanitizedUpdates.notifications
    }),
    ...(mergedTelemetry !== undefined ? { telemetry: mergedTelemetry } : {})
  }
  publishSettingsUpdate(operations, updates, sanitizedUpdates, previousSettings, options)
  return operations.state.settings
}
