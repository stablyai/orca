import { allowBackgroundTelemetry } from '../../../../../shared/privacy/privacy-policy'
import { useEffect } from 'react'
import type { AgentDashboardSurface } from '../../../../../shared/telemetry/schemas/telemetry-agent-dashboard-event-schemas'
import { getConsentState, track, trackWithResult } from '@/diagnostics/telemetry/telemetry'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useAppStore } from '@/store/index'

export function useAgentDashboardTelemetry(surface: AgentDashboardSurface): void {
  const optedIn = useAppStore((state) => state.settings?.telemetry?.optedIn)
  const telemetryAllowed = useAppStore((state) => allowBackgroundTelemetry(state.settings))
  useEffect(() => {
    if (!telemetryAllowed) {
      return
    }
    track('agent_dashboard_opened', { surface })
  }, [surface, telemetryAllowed])

  useEffect(() => {
    if (!telemetryAllowed) {
      return
    }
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
  }, [surface, optedIn, telemetryAllowed])
}
