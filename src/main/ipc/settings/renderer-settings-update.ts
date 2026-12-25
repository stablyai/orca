import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  NEW_TAB_MENU_LAYOUT_SETTING,
  normalizeNewTabMenuLayout
} from '../../../shared/new-tab-menu/new-tab-menu-layout'

type LegacyTerminalScrollbackSettingsUpdate = Partial<GlobalSettings> & {
  terminalScrollbackBytes?: unknown
}

export function sanitizeRendererSettingsUpdate(
  args: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This legacy field is removed before the typed update is returned.
  const { terminalScrollbackBytes: _legacyScrollbackBytes, ...sanitizedArgs } =
    args as LegacyTerminalScrollbackSettingsUpdate
  void _legacyScrollbackBytes
  // Plugin consent and enablement require main's reviewed-fingerprint handlers.
  // Account configuration must stop old writers and commit through the host account operation.
  delete sanitizedArgs.antigravityChatAuth
  if (process.platform === 'linux') {
    delete sanitizedArgs.codexManagedAccounts
  }
  delete sanitizedArgs.pluginConsents
  delete sanitizedArgs.disabledPlugins
  delete sanitizedArgs.pluginExternalHostGrants
  // Main-owned: frozen rollout cohorts and one-shot stamps are written only on load.
  delete sanitizedArgs.agentHookAdmission
  delete sanitizedArgs.settingsFileState
  delete sanitizedArgs.floatingWorkspaceInSettings
  delete sanitizedArgs.floatingTerminalDefaultedForAllUsers
  delete sanitizedArgs.worktreeCardStyleInSettings
  delete sanitizedArgs.workspaceBoardAvailable
  delete sanitizedArgs.skillsPageAvailable
  delete sanitizedArgs.orcaChatHistoryNoticeEligible
  delete sanitizedArgs.agentCliAutoUpdatePromptSeen
  delete sanitizedArgs.agentCliAutoUpdateDefault
  // Telemetry identity, consent, and cohorts are main-owned.
  delete sanitizedArgs.telemetry
  if (
    'browserPasswordsFillRequiresReauth' in sanitizedArgs &&
    typeof sanitizedArgs.browserPasswordsFillRequiresReauth !== 'boolean'
  ) {
    delete sanitizedArgs.browserPasswordsFillRequiresReauth
  }
  if (
    'nativeChatLinkBareGitHubReferences' in sanitizedArgs &&
    typeof sanitizedArgs.nativeChatLinkBareGitHubReferences !== 'boolean'
  ) {
    delete sanitizedArgs.nativeChatLinkBareGitHubReferences
  }
  for (const key of Object.values(NEW_TAB_MENU_LAYOUT_SETTING)) {
    if (key in sanitizedArgs) {
      sanitizedArgs[key] = normalizeNewTabMenuLayout(sanitizedArgs[key])
    }
  }
  return sanitizedArgs
}
