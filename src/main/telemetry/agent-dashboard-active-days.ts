import type { AgentDashboardSurface } from '../../shared/telemetry/schemas/telemetry-agent-dashboard-event-schemas'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { Store } from '../persistence/loading-store/store'

/** UTC day each dashboard surface was last reported this session; caps the event at once a day. */
export const trackedDashboardActiveDays = new Map<AgentDashboardSurface, number>()

export function getDashboardActiveSurface(
  name: string,
  props: unknown
): AgentDashboardSurface | null {
  if (
    name !== 'agent_dashboard_active' ||
    !props ||
    typeof props !== 'object' ||
    !('surface' in props)
  ) {
    return null
  }
  return props.surface === 'in_window' || props.surface === 'popout' ? props.surface : null
}

export function isDashboardActiveDayTracked(surface: AgentDashboardSurface, day: number): boolean {
  return (trackedDashboardActiveDays.get(surface) ?? -1) >= day
}

export function resolveTrackedDashboardActive(
  name: string,
  props: unknown,
  now: number
): { surface: AgentDashboardSurface; day: number; alreadyTracked: boolean } | null {
  const surface = getDashboardActiveSurface(name, props)
  if (!surface) {
    return null
  }
  const day = Math.floor(now / 86_400_000)
  return { surface, day, alreadyTracked: isDashboardActiveDayTracked(surface, day) }
}

export function shouldSkipPersistedDashboardActiveDay(
  settings: GlobalSettings,
  surface: AgentDashboardSurface,
  day: number
): boolean {
  if (settings.experimentalAgentDashboardPopout !== true) {
    return true
  }
  const savedDay = settings.telemetry?.agentDashboardActiveDays?.[surface] ?? -1
  if (savedDay >= day) {
    trackedDashboardActiveDays.set(surface, savedDay)
    return true
  }
  return false
}

export function hasTrackedAgentDashboardActiveToday(props: unknown): boolean {
  if (!props || typeof props !== 'object' || !('surface' in props)) {
    return false
  }
  const surface = props.surface
  return (
    (surface === 'in_window' || surface === 'popout') &&
    (trackedDashboardActiveDays.get(surface) ?? -1) >= Math.floor(Date.now() / 86_400_000)
  )
}

export function saveDashboardActiveDay(
  store: Store,
  settings: GlobalSettings,
  surface: AgentDashboardSurface,
  day: number
): void {
  if (!settings.telemetry) {
    return
  }
  trackedDashboardActiveDays.set(surface, day)
  try {
    store.updateSettings({
      telemetry: {
        ...settings.telemetry,
        agentDashboardActiveDays: { ...settings.telemetry.agentDashboardActiveDays, [surface]: day }
      }
    })
  } catch (err) {
    console.warn('[telemetry] failed to persist dashboard daily usage limit', err)
  }
}
