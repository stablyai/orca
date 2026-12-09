import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '../../../store/index'

import { getConsentState } from '../../../diagnostics/telemetry/telemetry'
import { firstLaunchTelemetryNotice } from '../../../../../shared/telemetry/telemetry-settings-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

const LazyFirstLaunchBanner = lazyWithRetry(
  () => import('./FirstLaunchBanner').then((module) => ({ default: module.FirstLaunchBanner })),
  { reloadKey: 'telemetry-first-launch-banner' }
)

export function TelemetryFirstLaunchSurface({
  inline = false
}: { inline?: boolean } = {}): React.JSX.Element | null {
  const notice = useAppStore((s) => firstLaunchTelemetryNotice(s.settings?.telemetry))
  const fetchSettings = useAppStore((s) => s.fetchSettings)
  const [collecting, setCollecting] = useState(false)
  useEffect(() => {
    if (notice !== 'fresh' || isWebClientLocation()) {
      return
    }
    let active = true
    void getConsentState().then((consent) => {
      if (active) {
        setCollecting(consent.effective === 'enabled' && consent.collecting === true)
      }
    })
    return () => {
      active = false
    }
  }, [notice])
  if (
    !notice ||
    isWebClientLocation() ||
    (notice === 'fresh' && !collecting) ||
    (inline && notice !== 'fresh')
  ) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <LazyFirstLaunchBanner notice={notice} inline={inline} fetchSettings={fetchSettings} />
    </Suspense>
  )
}
