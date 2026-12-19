import type { StoreRuntimeState } from '../store-runtime-state'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export type AudienceRuntime = Pick<
  StoreRuntimeState,
  'writeGeneration' | 'lastDurableWriteGeneration'
>
type Audience = Pick<
  GlobalSettings,
  'androidProjectDevices' | 'autoShareProjectEmulators' | 'mobileEmulatorEnabled'
>
const pending = new WeakMap<AudienceRuntime, { generation: number; previous: Audience }>()

export function changesAudience(updates: Partial<GlobalSettings>) {
  return (
    'androidProjectDevices' in updates ||
    'autoShareProjectEmulators' in updates ||
    'mobileEmulatorEnabled' in updates
  )
}

export function pendingAudience(runtime: AudienceRuntime) {
  const entry = pending.get(runtime)
  return entry && runtime.lastDurableWriteGeneration < entry.generation ? entry.previous : undefined
}

export function trackAudience(
  runtime: AudienceRuntime,
  settings: GlobalSettings,
  updates: Partial<GlobalSettings>
) {
  if (!changesAudience(updates)) {
    return
  }
  const { androidProjectDevices, autoShareProjectEmulators, mobileEmulatorEnabled } =
    pendingAudience(runtime) ?? settings
  // Save listeners run before the write generation advances.
  pending.set(runtime, {
    generation: runtime.writeGeneration + 1,
    previous: { androidProjectDevices, autoShareProjectEmulators, mobileEmulatorEnabled }
  })
}
