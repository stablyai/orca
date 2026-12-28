/** The owner's switch for the whole Fleet feature on this coordinator (its desktop setting). */
export type FleetSwitchHost = {
  parts: {
    host: { requireStore?: () => { getSettings(): { experimentalFleetDashboard?: boolean } } }
  }
}

export function isFleetDashboardOn(runtime: FleetSwitchHost): boolean {
  try {
    return runtime.parts.host.requireStore?.().getSettings().experimentalFleetDashboard === true
  } catch {
    return false
  }
}
