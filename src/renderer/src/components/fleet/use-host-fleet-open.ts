import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useCallback } from 'react'
import { appStoreActions } from '@/store/actions'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { fleetOffer, type FleetOffer } from './fleet-coordinators'
import type { FleetViewIntent } from '../../../../shared/orchestration/fleet-dashboard/fleet-view-request'

/** A paired server's Fleet: what it offers, whether its Fleet page is showing, and how to open it. */
export function useHostFleetOpen(
  environmentId: string,
  label: string
): {
  offer: FleetOffer
  active: boolean
  open: (intent?: FleetViewIntent) => void
} {
  const offer = useRuntimeHostStatusViewSelector(environmentId, fleetOffer)
  const openFleetPage = appStoreActions.openFleetPage
  const active = useAppStoreFields(
    ['activeView', 'fleetView'],
    (s) =>
      s.activeView === 'fleet' &&
      s.fleetView.target.kind === 'environment' &&
      s.fleetView.target.environmentId === environmentId
  )
  const open = useCallback(
    (intent?: FleetViewIntent) =>
      openFleetPage({ target: { kind: 'environment', environmentId }, intent, label }),
    [environmentId, label, openFleetPage]
  )
  return { offer, active, open }
}
