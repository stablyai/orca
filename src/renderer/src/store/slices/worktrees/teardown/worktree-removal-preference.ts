import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { RemoveWorktreeOptions } from './worktree-removal-options'

export function resolveWorktreeRemovalPreference(
  settings: GlobalSettings | null,
  force: boolean | undefined,
  options: RemoveWorktreeOptions | undefined
): {
  forgetLocalOnly: boolean
  force: boolean | undefined
  options: RemoveWorktreeOptions | undefined
} {
  const forgetLocalOnly = options?.mode === 'forget-local'
  // Unregistering never deletes files, so the force-delete preference has nothing to waive.
  const alwaysForceDelete =
    !forgetLocalOnly &&
    options?.registrationOnly !== true &&
    settings?.alwaysForceDeleteWorktrees === true
  return {
    forgetLocalOnly,
    force: alwaysForceDelete || force,
    options: alwaysForceDelete ? { ...options, allowUnverifiedPtyStop: true } : options
  }
}
