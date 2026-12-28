import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { runtimeHostContactForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import { useAppStore } from '@/store/index'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'

export function useSettingsHostContact(scope: SettingsHostScope): {
  key: string
  scope: SettingsHostScope
} {
  const environmentId = scope.target.kind === 'environment' ? scope.target.environmentId : null
  const pairing = useAppStore((state) => {
    const host = state.runtimeEnvironments.find((item) => item.id === environmentId)
    return host?.pairingRevision ?? host?.createdAt ?? 0
  })
  const contact = useRuntimeHostStatusSelector(
    environmentId,
    (entry) =>
      `${environmentId ? getRuntimeEnvironmentConnectionGeneration(environmentId) : 0}:${entry?.hostContactEpoch ?? 0}`
  )
  const contacted = useRuntimeHostStatusSelector(
    environmentId,
    (entry) => environmentId === null || runtimeHostContactForEntry(entry).verdict === 'live'
  )
  const available = scope.available && contacted
  return {
    key: `${environmentId ?? 'local'}:${pairing}:${contact}:${available}`,
    scope: { ...scope, available }
  }
}
