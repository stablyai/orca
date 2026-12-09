import { createContext, useContext } from 'react'
import type { FleetHistoryWork } from '../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import type { FleetHistoryState } from './use-fleet-history'

export type FleetHistoryView = FleetHistoryState & {
  nowMs: number
  /** The coordinator's name when it is a paired server; null for this computer. */
  selfName: string | null
  open: (work: FleetHistoryWork) => void
}

export const FleetHistoryContext = createContext<FleetHistoryView | null>(null)

/** The selected coordinator's history; null outside the Fleet page or on an older coordinator. */
export function useFleetHistoryView(): FleetHistoryView | null {
  return useContext(FleetHistoryContext)
}
