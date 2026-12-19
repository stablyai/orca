import { useAppStoreFields } from '@/store/use-app-store-keys'
import { lazy, useEffect } from 'react'
import { appStoreActions } from '@/store/actions'

const FleetPage = lazy(() => import('./FleetPage'))

/** This coordinator's Fleet page exists only while its setting is on: turned off (or a stale
 *  restored view), it leaves the page, which ends its stream and reads. A paired server's fleet
 *  follows that server's switch, which its calls enforce. */
export function FleetPageGate(): React.JSX.Element | null {
  const localEnabled = useAppStoreFields(
    ['settings'],
    (s) => s.settings?.experimentalFleetDashboard === true
  )
  const remote = useAppStoreFields(['fleetView'], (s) => s.fleetView.target.kind === 'environment')
  const settingsLoaded = useAppStoreFields(
    ['settings'],
    (s) => s.settings !== null && s.settings !== undefined
  )
  const closeFleetPage = appStoreActions.closeFleetPage
  const enabled = remote || localEnabled
  useEffect(() => {
    if (settingsLoaded && !enabled) {
      closeFleetPage()
    }
  }, [closeFleetPage, enabled, settingsLoaded])
  return enabled ? <FleetPage /> : null
}
