import { useEffect } from 'react'
import type { AgentDashboardSurface } from '../../../../../shared/telemetry/schemas/telemetry-agent-dashboard-event-schemas'
import { getConsentState, track, trackWithResult } from '@/diagnostics/telemetry/telemetry'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function useAgentDashboardTelemetry(surface: AgentDashboardSurface): void {
  const optedIn = useAppStoreKey('settings', (settings) => settings?.telemetry?.optedIn)
  useEffect(() => {
    track('agent_dashboard_opened', { surface })
  }, [surface])

  useEffect(() => {
    let disposed = false
    let stopObserving: (() => void) | undefined
    let lastObservedDay = -1
    let inFlight = false
    const observe = (): void => {
      const day = Math.floor(Date.now() / 86_400_000)
      if (day === lastObservedDay || inFlight) {
        return
      }
      inFlight = true
      void trackWithResult('agent_dashboard_active', { surface }).then((recorded) => {
        inFlight = false
        if (!disposed && recorded !== false) {
          lastObservedDay = day
        }
      })
    }
    void getConsentState().then((consent) => {
      if (disposed || consent.effective !== 'enabled') {
        return
      }
      stopObserving = installWindowVisibilityInterval({
        run: observe,
        intervalMs: 60_000
      })
    })
    return () => {
      disposed = true
      stopObserving?.()
    }
  }, [surface, optedIn])
}
