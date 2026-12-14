import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { FleetSnapshot } from '../../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  useAvailableFleetCoordinators,
  type FleetCoordinatorRef
} from '../../../fleet/fleet-coordinators'
import { parseFleetSnapshot } from '../../../../../../shared/orchestration/fleet-dashboard/fleet-snapshot-schema'

// Light: re-read only while the popover is open.
const FLEET_REFRESH_MS = 30_000

export type ResourceFleet = { ref: FleetCoordinatorRef; snapshot: FleetSnapshot }

/** Every coordinator's fleet this client can read, while the Resources popover is open; a
 *  coordinator that does not answer is left out. */
export function useResourceFleets(open: boolean): ResourceFleet[] {
  const coordinators = useAvailableFleetCoordinators()
  const [fleets, setFleets] = useState<ResourceFleet[]>([])
  useEffect(() => {
    if (!open || coordinators.length === 0) {
      setFleets([])
      return
    }
    let alive = true
    const read = async (): Promise<void> => {
      const answers = await Promise.all(
        coordinators.map(async (ref) => {
          try {
            const snapshot = parseFleetSnapshot(
              await callRuntimeRpc(ref.target, 'orchestration.fleetSnapshot', {})
            )
            return snapshot ? { ref, snapshot } : null
          } catch {
            return null
          }
        })
      )
      if (alive) {
        setFleets(answers.filter((fleet): fleet is ResourceFleet => fleet !== null))
      }
    }
    void read()
    const stop = installWindowVisibilityInterval({
      run: () => void read(),
      intervalMs: FLEET_REFRESH_MS,
      slowWhileUnfocused: true
    })
    return () => {
      alive = false
      stop()
    }
  }, [coordinators, open])
  return fleets
}
