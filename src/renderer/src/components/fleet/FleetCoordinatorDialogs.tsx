import { FleetActionDialogs } from './FleetActionDialogs'
import { WorkerJoinDialogs } from './worker-join/WorkerJoinDialogs'
import type { FleetCoordinator } from './use-fleet-coordinator'

/** The dialogs of one coordinator: its fleet actions and its worker-join flows. */
export function FleetCoordinatorDialogs({
  coordinator
}: {
  coordinator: FleetCoordinator
}): React.JSX.Element {
  return (
    <>
      <FleetActionDialogs
        actions={coordinator.actions}
        hosts={coordinator.state.snapshot?.hosts.items ?? []}
        target={coordinator.ref.target}
        selfLabel={coordinator.ref.label}
      />
      {coordinator.join ? (
        <WorkerJoinDialogs join={coordinator.join.join} dialogs={coordinator.join.dialogs} />
      ) : null}
    </>
  )
}
