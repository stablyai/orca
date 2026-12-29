import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { newAgentLoaderEnabled } from '#shared/settings/new-agent-loader'
import {
  SETTINGS_CHANGED_WHITELIST,
  type SettingsChangedKey
} from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { Store } from '../../persistence/loading-store/store'
import { trackAutomaticAccountSwitchingSettingUpdate } from '../../telemetry/automatic-account-switch-limit-telemetry'
import { track } from '../../telemetry/client'
import { unifiedSidebarMode } from '../../telemetry/unified-sidebar-mode'
import { prepareLocalWorktreeRootsForRepos } from '../../workspaces/creation/worktree-root-preparation'
import { scheduleCurrentWorktreeBaseDirectoryWatcherSync } from '../../workspaces/watchers/base-directory/worktree-base-directory-watcher'

const SETTINGS_CHANGED_WHITELIST_SET = new Set<string>(SETTINGS_CHANGED_WHITELIST)

type SettingsTransition = {
  sanitizedArgs: Partial<GlobalSettings>
  before: GlobalSettings
  result: GlobalSettings
}

export function trackDashboardAndAccountSwitchingUpdate({
  sanitizedArgs,
  before,
  result
}: SettingsTransition): void {
  if (
    'experimentalAgentDashboardPopout' in sanitizedArgs &&
    before.experimentalAgentDashboardPopout !== result.experimentalAgentDashboardPopout
  ) {
    track('agent_dashboard_enabled', { enabled: result.experimentalAgentDashboardPopout === true })
  }
  trackAutomaticAccountSwitchingSettingUpdate(before, result, sanitizedArgs)
}

export function refreshWorktreeRootsAfterUpdate({
  store,
  sanitizedArgs,
  before,
  result
}: SettingsTransition & { store: Store }): void {
  if (
    ('workspaceDir' in sanitizedArgs && before.workspaceDir !== result.workspaceDir) ||
    ('nestWorkspaces' in sanitizedArgs && before.nestWorkspaces !== result.nestWorkspaces)
  ) {
    void prepareLocalWorktreeRootsForRepos(store)
    scheduleCurrentWorktreeBaseDirectoryWatcherSync()
  }
}

export function trackChangedSettings({ sanitizedArgs, before, result }: SettingsTransition): void {
  if (
    'experimentalUnifiedSidebar' in sanitizedArgs ||
    'unifiedSidebarIntro' in sanitizedArgs ||
    'unifiedSidebarView' in sanitizedArgs
  ) {
    const previousMode = unifiedSidebarMode(before)
    const mode = unifiedSidebarMode(result)
    if (previousMode !== mode) {
      track('unified_sidebar_changed', { previous_mode: previousMode, mode })
    }
  }
  const loaderEnabled = newAgentLoaderEnabled(result)
  if (newAgentLoaderEnabled(before) !== loaderEnabled) {
    track('new_agent_loader_changed', {
      enabled: loaderEnabled,
      first_choice: before.experimentalNewAgentLoader === undefined
    })
  }
  // Generic settings_changed reports allowlisted boolean keys only, never raw values.
  for (const key of Object.keys(sanitizedArgs)) {
    const afterValue = Reflect.get(result, key)
    if (
      SETTINGS_CHANGED_WHITELIST_SET.has(key) &&
      Reflect.get(before, key) !== afterValue &&
      typeof afterValue === 'boolean'
    ) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SETTINGS_CHANGED_WHITELIST_SET guards membership in SettingsChangedKey.
      track('settings_changed', { setting_key: key as SettingsChangedKey, value_kind: 'bool' })
    }
  }
}
