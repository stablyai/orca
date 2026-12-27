import { nativeChatPickerMostUsedCount } from '#shared/native-chat/settings/native-chat-appearance-settings'
import { normalizeAgentLaunchChoices } from '../../../../../shared/agent-launch/choices/agent-launch-choices'
import {
  hasLegacyMatchTerminalSidebar,
  syncLegacyMatchTerminalSidebar
} from '../../../../../shared/plugins/appearance/plugin-theme-settings'
import { isAgentChatPermissionMode } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { normalizeNativeChatAppearanceSettings } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import {
  normalizeAgentDefaultSurface,
  carriedChatUiLaunchSettings
} from '../../../../../shared/native-chat/settings/native-chat-providers'
import { normalizeAutoRenameBranchFromWorkDefaultOn } from '../../../../../shared/source-control/ai/settings/auto-rename-branch-from-work-settings'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'

import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { normalizeTerminalCustomThemes } from '../../../../../shared/terminal-themes/terminal-custom-themes'
import { splitLegacyTerminalColorOverrides } from '../../../../../shared/terminal-themes/terminal-color-overrides'
import {
  normalizeTuiAgentArgsRecord,
  normalizeTuiAgentEnvRecord
} from '../../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  YOLO_TUI_AGENT_ARGS,
  YOLO_TUI_AGENT_ENV
} from '../../../../../shared/agent-launch/permissions/tui-agent-permissions'
import { hasTypedAgentPermission } from '../../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { migrateAgentPermissionChoice } from '../../../../../shared/agent-launch/permissions/tui-agent-permission-lift'
import { normalizeOsc52ClipboardDefaultOn } from '../../../../../shared/terminal/clipboard/osc52-clipboard-settings'
import { normalizeTerminalCursorStyleDefault } from '../../../../../shared/terminal/appearance/terminal-cursor-style-settings'
import { normalizeDisabledTuiAgents } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { normalizeUiLanguage } from '../../../../../shared/i18n/ui-language'
import { migratePortugueseUiLanguageOnLoad } from '#shared/settings/portuguese-ui-language-migration'
import { normalizeNewTabMenuLayout } from '../../../../../shared/new-tab-menu/new-tab-menu-layout'

/** A browser-saved settings blob with each load-time migration applied. */
export function migrateStoredWebSettings(
  stored: Partial<GlobalSettings> & RetiredWebSettings
): Partial<GlobalSettings> {
  const current = stripRetiredWebChatSettings(stored)
  return {
    ...current,
    ...carryChatUiChoices(stored),
    ...migrateBrowserSavedAgentPermission(stored),
    ...normalizeAutoRenameBranchFromWorkDefaultOn(stored),
    ...normalizeTerminalCursorStyleDefault(stored),
    ...normalizeOsc52ClipboardDefaultOn(stored),
    terminalCustomThemes: normalizeTerminalCustomThemes(stored.terminalCustomThemes),
    ...splitLegacyTerminalColorOverrides(stored),
    ...migratePortugueseUiLanguageOnLoad(stored),
    ...(hasLegacyMatchTerminalSidebar(stored) ? syncLegacyMatchTerminalSidebar(stored, true) : {})
  }
}

/** Retired host intent must not become a new browser-owned legacy choice. */
export function stripRetiredWebChatSettings(
  settings: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  const current = { ...settings }
  for (const key of [
    'experimentalNativeChat',
    'experimentalStructuredNativeChat',
    'openAgentTabsInChatByDefault'
  ]) {
    Reflect.deleteProperty(current, key)
  }
  return current
}

/** Browser-local keys that unrelated host settings.update replies must not overwrite. */
export function stripBrowserLocalRuntimeSettings(
  settings: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  const current = stripRetiredWebChatSettings(settings)
  for (const key of [
    'nativeChatAutoContinueAfterUsageLimit',
    'agentDefaultSurface',
    'nativeChatProviders',
    'voice',
    'hostNotifications',
    'newTabMenuLayout',
    'floatingTerminalNewTabMenuLayout',
    'terminalThemeDark',
    'terminalThemeLight',
    'terminalUseSeparateLightTheme',
    'defaultWorktreeHostId',
    'terminalRemotePredictiveEcho',
    'terminalRemotePredictiveEchoStyle',
    'hostSettingOverrides',
    // What the host accepts from a desktop; a browser never writes those, so it keeps no copy.
    'hostSettingWrites'
  ]) {
    Reflect.deleteProperty(current, key)
  }
  return current
}

type RetiredWebSettings = { experimentalNativeChat?: unknown }

export function needsChatUiChoiceCarry(stored: Partial<GlobalSettings>): boolean {
  return (
    Object.hasOwn(stored, 'experimentalNativeChat') && !Object.hasOwn(stored, 'agentDefaultSurface')
  )
}

export function retainOriginalWebChatSetting(
  settings: Partial<GlobalSettings>,
  rawOwner: Partial<GlobalSettings> & RetiredWebSettings
) {
  return {
    ...stripRetiredWebChatSettings(settings),
    ...(Object.hasOwn(rawOwner, 'experimentalNativeChat')
      ? { experimentalNativeChat: rawOwner.experimentalNativeChat }
      : {})
  }
}

/** Raw modern field presence ends carry; retained old data is never live intent again. */
function carryChatUiChoices(stored: Partial<GlobalSettings> & RetiredWebSettings) {
  if (!needsChatUiChoiceCarry(stored)) {
    return {}
  }
  return carriedChatUiLaunchSettings(
    stored.nativeChatProviders,
    stored.experimentalNativeChat === true
  )
}

/** Move legacy browser-saved permission flags so stored defaults cannot duplicate them; missing keys used the shipped default. */
function migrateBrowserSavedAgentPermission(stored: Partial<GlobalSettings>) {
  if (hasTypedAgentPermission(stored) || (!stored.agentDefaultArgs && !stored.agentDefaultEnv)) {
    return {}
  }
  const { agentLaunchChoices: _browserChoices, ...permission } = migrateAgentPermissionChoice(
    {
      agentDefaultArgs: { ...YOLO_TUI_AGENT_ARGS, ...stored.agentDefaultArgs },
      agentDefaultEnv: { ...YOLO_TUI_AGENT_ENV, ...stored.agentDefaultEnv },
      agentLaunchChoices: {}
    },
    null
  )
  return permission
}

export function mergeSettings(
  base: GlobalSettings,
  updates: Partial<GlobalSettings>,
  options: { preserveAutoRenameBranchFromWorkUpdate?: boolean } = {}
): GlobalSettings {
  const defaults = getDefaultSettings('~')
  const merged = {
    ...base,
    ...updates,
    notifications: {
      // Why: browser-stored settings can predate a newer notification field.
      ...defaults.notifications,
      ...base.notifications,
      ...updates.notifications
    },
    githubProjects: {
      ...(base.githubProjects ?? defaults.githubProjects),
      ...updates.githubProjects
    } as GlobalSettings['githubProjects'],
    disabledTuiAgents: normalizeDisabledTuiAgents(
      updates.disabledTuiAgents ?? base.disabledTuiAgents
    ),
    agentDefaultArgs: normalizeTuiAgentArgsRecord(
      updates.agentDefaultArgs ?? base.agentDefaultArgs
    ),
    ...(updates.agentLaunchChoices !== undefined || base.agentLaunchChoices !== undefined
      ? {
          agentLaunchChoices: normalizeAgentLaunchChoices(
            updates.agentLaunchChoices ?? base.agentLaunchChoices
          )
        }
      : {}),
    agentDefaultEnv: normalizeTuiAgentEnvRecord(updates.agentDefaultEnv ?? base.agentDefaultEnv),
    voice: {
      ...(base.voice ?? defaults.voice),
      ...updates.voice
    } as NonNullable<GlobalSettings['voice']>,
    activeRuntimeEnvironmentId: Object.hasOwn(updates, 'activeRuntimeEnvironmentId')
      ? (updates.activeRuntimeEnvironmentId ?? null)
      : (base.activeRuntimeEnvironmentId ?? null),
    terminalCustomThemes: normalizeTerminalCustomThemes(
      updates.terminalCustomThemes ?? base.terminalCustomThemes
    ),
    agentDefaultSurface: normalizeAgentDefaultSurface(
      Object.hasOwn(updates, 'agentDefaultSurface')
        ? updates.agentDefaultSurface
        : base.agentDefaultSurface
    ),
    nativeChatAppearance: normalizeNativeChatAppearanceSettings(
      Object.hasOwn(updates, 'nativeChatAppearance')
        ? updates.nativeChatAppearance
        : base.nativeChatAppearance
    ),
    newTabMenuLayout: normalizeNewTabMenuLayout(
      Object.hasOwn(updates, 'newTabMenuLayout') ? updates.newTabMenuLayout : base.newTabMenuLayout
    ),
    floatingTerminalNewTabMenuLayout: normalizeNewTabMenuLayout(
      Object.hasOwn(updates, 'floatingTerminalNewTabMenuLayout')
        ? updates.floatingTerminalNewTabMenuLayout
        : base.floatingTerminalNewTabMenuLayout
    ),
    uiLanguage: normalizeUiLanguage(updates.uiLanguage ?? base.uiLanguage),
    experimentalActivityCenter:
      (Object.hasOwn(updates, 'experimentalAppRail')
        ? updates.experimentalAppRail === true
        : base.experimentalAppRail === true) &&
      (Object.hasOwn(updates, 'experimentalActivityCenter')
        ? updates.experimentalActivityCenter === true
        : base.experimentalActivityCenter === true)
  }
  return {
    ...merged,
    ...normalizeAutoRenameBranchFromWorkDefaultOn(merged, {
      preserveExplicitValue: options.preserveAutoRenameBranchFromWorkUpdate
    })
  }
}

/** The host's new-chat permission default (the host seeds from it), kept only when a known mode. */
export function runtimeChatPermissionSetting(
  settings: Partial<GlobalSettings>,
  _includeAgentOverrides = true
): Pick<GlobalSettings, 'nativeChatPermissionMode'> {
  return isAgentChatPermissionMode(settings.nativeChatPermissionMode)
    ? { nativeChatPermissionMode: settings.nativeChatPermissionMode }
    : {}
}

/** The computer does the counting, so paired browsers share its switch and row number. */
export function runtimeChatPickerMostUsedSettings(
  settings: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  return {
    ...(typeof settings.nativeChatPickerMostUsed === 'boolean'
      ? { nativeChatPickerMostUsed: settings.nativeChatPickerMostUsed }
      : {}),
    ...(typeof settings.nativeChatPickerMostUsedCount === 'number'
      ? { nativeChatPickerMostUsedCount: settings.nativeChatPickerMostUsedCount }
      : {})
  }
}

/** What a computer reports; an older one reports neither, so it must not keep the last computer's. */
export function hostChatPickerMostUsedSettings(
  settings: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  return {
    nativeChatPickerMostUsed: settings.nativeChatPickerMostUsed === true,
    nativeChatPickerMostUsedCount: nativeChatPickerMostUsedCount(settings)
  }
}

export function isStoredSettingsObject(raw: string | null): boolean {
  if (!raw) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
  } catch {
    return false
  }
}

/** Workspace root and nesting settings owned by the paired serving host. */
export function runtimeWorkspaceDirectorySettings(
  settings: Partial<GlobalSettings>
): Partial<Pick<GlobalSettings, 'workspaceDir' | 'nestWorkspaces'>> {
  return {
    ...(typeof settings.workspaceDir === 'string' ? { workspaceDir: settings.workspaceDir } : {}),
    ...(typeof settings.nestWorkspaces === 'boolean'
      ? { nestWorkspaces: settings.nestWorkspaces }
      : {})
  }
}

export function runtimeWorkspaceDirectorySettingUpdates(
  updates: Partial<GlobalSettings>
): Partial<Pick<GlobalSettings, 'workspaceDir' | 'nestWorkspaces'>> {
  return {
    ...(typeof updates.workspaceDir === 'string' ? { workspaceDir: updates.workspaceDir } : {}),
    ...(typeof updates.nestWorkspaces === 'boolean'
      ? { nestWorkspaces: updates.nestWorkspaces }
      : {})
  }
}

export function isSameRuntimeEnvironment(
  current: { id: string; pairingRevision?: number; createdAt: number } | null,
  requested: { id: string; pairingRevision?: number; createdAt: number }
): boolean {
  return (
    current?.id === requested.id &&
    (current.pairingRevision ?? current.createdAt) ===
      (requested.pairingRevision ?? requested.createdAt)
  )
}

export function stripStaleEnvironmentRuntimeSettings(settings: Partial<GlobalSettings>): void {
  delete settings.worktreeCardDetailsRow
  delete settings.experimentalWorktreeCardV2
  delete settings.worktreeCardStyleInSettings
  delete settings.experimentalNewWorktreeCardStyle
  delete settings.workspaceDir
  delete settings.nestWorkspaces
  delete settings.nativeChatPickerMostUsed
  delete settings.nativeChatPickerMostUsedCount
}
