import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  SETTINGS_CHANGED_WHITELIST,
  type SettingsChangedKey
} from '../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { Store } from '../../persistence/loading-store/store'
import { trackAutomaticAccountSwitchingSettingUpdate } from '../../telemetry/automatic-account-switch-limit-telemetry'
import { track } from '../../telemetry/client'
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

/** Emits allowlisted boolean keys only, never raw values; new value kinds need matching schema support. */
export function trackChangedSettings({ sanitizedArgs, before, result }: SettingsTransition): void {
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
