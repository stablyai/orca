import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isListedRemoteServer } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useSettingsHostLabel } from '../host-scope/use-host-setting'
import { useServerUpdatesItself } from './use-server-updates-itself'

/** What the Updates group offers for `target`; Orca web has only server rows, so it needs a server. */
export function useUpdatesGroupSearchOptions(target: RuntimeClientTarget): {
  includeUpdatesHeading: boolean
  selfUpdatingServerLabel: string | undefined
} {
  // The saved servers, not their update entries: those only exist after the first check.
  const hasServer = useAppStoreKey('runtimeEnvironments', (environments) =>
    environments.some(isListedRemoteServer)
  )
  const updatesItself = useServerUpdatesItself(target)
  const label = useSettingsHostLabel(target)
  return {
    includeUpdatesHeading: !isWebClientLocation() || hasServer || updatesItself,
    selfUpdatingServerLabel: updatesItself ? label : undefined
  }
}
