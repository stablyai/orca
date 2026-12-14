import { useEffect } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { selectFleetTarget } from '@/components/maintenance/update-card/fleet-update-model'
import { useAppStore } from '@/store/index'
import { verifiedFleetHostSetKey } from '@/store/slices/runtime-host-updates/fleet-update-target'
import { useAppStoreWithHostStatusesWhen } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import type { AppState } from '@/store/types'

const selectHostSetKey = (state: AppState, statuses: RuntimeStatuses): string =>
  verifiedFleetHostSetKey(state.runtimeEnvironments, statuses)

/** Reads servers' status when the fleet target or the verified host set changes; never checks or polls. */
export function useFleetInspectionTrigger(): void {
  // Paired web windows have no fleet, so they register no host-status listener at all.
  const hostSetKey = useAppStoreWithHostStatusesWhen(
    !isPairedWebClientWindow(),
    selectHostSetKey,
    ''
  )
  const target = useAppStore(selectFleetTarget)
  useEffect(() => {
    // An empty set is sent too, so a sole server that leaves and returns is read again.
    void useAppStore.getState().requestFleetInspection(hostSetKey)
  }, [hostSetKey, target])
}
