import { lazy, useEffect } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'

const FleetPage = lazy(() => import('./FleetPage'))

/** This coordinator's Fleet page exists only while its setting is on: turned off (or a stale
 *  restored view), it leaves the page, which ends its stream and reads. A paired server's fleet
 *  follows that server's switch, which its calls enforce. */
export function FleetPageGate(): React.JSX.Element | null {
  const localEnabled = useAppStore((s) => s.settings?.experimentalFleetDashboard === true)
  const remote = useAppStore((s) => s.fleetView.target.kind === 'environment')
  const settingsLoaded = useAppStore((s) => s.settings !== null && s.settings !== undefined)
  const closeFleetPage = appStoreActions.closeFleetPage
  const enabled = remote || localEnabled
  useEffect(() => {
    if (settingsLoaded && !enabled) {
      closeFleetPage()
    }
  }, [closeFleetPage, enabled, settingsLoaded])
  return enabled ? <FleetPage /> : null
}
