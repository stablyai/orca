import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getHostSettingOverride } from '../../../../shared/execution-host/host-setting-overrides'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

/** Whether a settings update moved where this computer's projects put new worktrees. */
export function didLocalWorktreeRootsChange(
  updates: Partial<GlobalSettings>,
  before: GlobalSettings,
  after: GlobalSettings
): boolean {
  return (
    ('workspaceDir' in updates && before.workspaceDir !== after.workspaceDir) ||
    ('nestWorkspaces' in updates && before.nestWorkspaces !== after.nestWorkspaces) ||
    ('hostSettingOverrides' in updates &&
      getHostSettingOverride(before, LOCAL_EXECUTION_HOST_ID, 'defaultWorktreeLocation') !==
        getHostSettingOverride(after, LOCAL_EXECUTION_HOST_ID, 'defaultWorktreeLocation'))
  )
}
