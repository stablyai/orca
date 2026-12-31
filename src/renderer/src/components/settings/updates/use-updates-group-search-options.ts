import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isListedRemoteServer } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useSettingsHostLabel } from '../host-scope/use-host-setting'
import { useServerUpdatesItself } from './use-server-updates-itself'

/** What the Updates group offers for `target`; Orca web has only server rows, so it needs a server. */
export function useUpdatesGroupSearchOptions(target: RuntimeClientTarget): {
  includeUpdatesHeading: boolean
  includeRemoteServerUpdates: boolean
  selfUpdatingServerLabel: string | undefined
} {
  const isWeb = isWebClientLocation()
  const hasUpdateEntries = useAppStoreKey('remoteServerUpdates', (updates) => updates.size > 0)
  // Update entries only exist after the first check, which web search has to be able to reach.
  const awaitsServerCheck = useAppStoreFields(
    ['runtimeEnvironments', 'remoteServerUpdatesCheckRevision', 'remoteServerUpdatesChecking'],
    (state) =>
      isWeb &&
      (state.remoteServerUpdatesCheckRevision === 0 || state.remoteServerUpdatesChecking) &&
      state.runtimeEnvironments.some(isListedRemoteServer)
  )
  const updatesItself = useServerUpdatesItself(target)
  const label = useSettingsHostLabel(target)
  const includeRemoteServerUpdates = hasUpdateEntries || awaitsServerCheck
  return {
    includeUpdatesHeading: !isWeb || includeRemoteServerUpdates || updatesItself,
    includeRemoteServerUpdates,
    selfUpdatingServerLabel: updatesItself ? label : undefined
  }
}
