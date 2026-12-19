import { useMemo } from 'react'
import type { FleetHistoryWork } from '../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import { FleetHistoryContext, type FleetHistoryView } from './fleet-history-context'
import type { FleetCoordinator } from './use-fleet-coordinator'
import { useFleetHistory } from './use-fleet-history'

/** Reads the selected coordinator's history once for every host and pool card under it. */
export function FleetHistoryProvider({
  coordinator,
  enabled,
  children
}: {
  coordinator: FleetCoordinator
  enabled: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const { ref, state, actions, nowMs } = coordinator
  const history = useFleetHistory(ref.target, state.snapshot?.at ?? null, enabled)
  const openWorker = actions.openWorker
  const view = useMemo<FleetHistoryView>(
    () => ({
      ...history,
      nowMs,
      selfName: ref.label ?? null,
      open: (work: FleetHistoryWork) =>
        openWorker({
          dispatchId: work.dispatchId,
          taskId: work.taskId,
          title: work.title,
          agent: work.agent,
          status: work.outcome,
          startedAt: work.startedAt
        })
    }),
    [history, nowMs, openWorker, ref.label]
  )
  return <FleetHistoryContext.Provider value={view}>{children}</FleetHistoryContext.Provider>
}
