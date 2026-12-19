/** The owner's switch for the whole Fleet feature on this coordinator (its desktop setting). */
export type FleetSwitchHost = {
  requireStore?: () => { getSettings(): { experimentalFleetDashboard?: boolean } }
}

export function isFleetDashboardOn(runtime: FleetSwitchHost): boolean {
  try {
    return runtime.requireStore?.().getSettings().experimentalFleetDashboard === true
  } catch {
    return false
  }
}
