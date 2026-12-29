import { useAppStore } from '@/store/index'
import type { SshRepoReadoption } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { migrateProjectGroupingOverridesSshTargetId } from '../../../../../../shared/project/grouping/project-grouping-settings'

// Why: a paired server re-keys only its own settings; this viewer's overrides name the server's target ids too.
export function migrateViewerGroupingOverridesForReadoptions(
  readoptions: readonly SshRepoReadoption[]
): void {
  const { settings, updateSettings } = useAppStore.getState()
  let overrides = settings?.projectGroupingOverrides
  let changed = false
  for (const { oldTargetId, newTargetId } of readoptions) {
    const next = migrateProjectGroupingOverridesSshTargetId(overrides, oldTargetId, newTargetId)
    if (next) {
      overrides = next
      changed = true
    }
  }
  if (changed) {
    void updateSettings({ projectGroupingOverrides: overrides })
  }
}
