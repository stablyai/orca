// Which connectors' "Add connector" setups are on screen, or were started lately: an account link one
// started is confirmed there instead of sending the owner to Settings, and connection reads stay live.
import { useLayoutEffect } from 'react'

export type SetupConnector = 'slack' | 'github' | 'linear' | 'discord' | 'lark'

// Long enough to finish one in the browser after its dialog closed.
export const CONNECTOR_SETUP_RECENT_MS = 10 * 60_000

const openCounts = new Map<SetupConnector, number>()
const lastTouched = new Map<SetupConnector, number>()

/** A setup of `connector` opened, closed, or sent the owner to the provider. */
export function noteConnectorSetup(connector: SetupConnector): void {
  lastTouched.set(connector, Date.now())
}

/** When a setup of `connector` last opened, closed or sent the owner out. */
export const lastConnectorSetup = (connector?: SetupConnector): number =>
  (connector && lastTouched.get(connector)) ?? -Infinity

/** Whether a setup of `connector` (any, when unnamed) is open or was in the last ten minutes. */
export function isConnectorSetupRecent(connector?: SetupConnector): boolean {
  return Array.from(lastTouched).some(
    ([name, at]) =>
      (connector === undefined || name === connector) &&
      ((openCounts.get(name) ?? 0) > 0 || Date.now() - at < CONNECTOR_SETUP_RECENT_MS)
  )
}

/** Whether an open setup confirms an account link that comes back through Orca; Slack's links come
 *  back to its own wait. */
export function isConnectorSetupOpen(): boolean {
  return Array.from(openCounts).some(([name, count]) => name !== 'slack' && count > 0)
}

/** Counts the calling setup dialog as open while `open` is true. */
export function useConnectorSetupOpen(connector: SetupConnector, open: boolean): void {
  // Before the passive effects of what the dialog shows, whose first reads must see it open.
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const count = (by: number): void => {
      openCounts.set(connector, (openCounts.get(connector) ?? 0) + by)
      noteConnectorSetup(connector)
    }
    count(1)
    return () => count(-1)
  }, [connector, open])
}
