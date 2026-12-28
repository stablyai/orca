import type { TaskRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import type { RemoteRunLinkRow } from './remote-run-links'
import type { DispatchCreator } from '../dispatch-depth'
import type { resolveRemotePlacementCreator } from './remote-placement-hold'

type TaskCreation = Omit<Parameters<OrchestrationDb['tasks']['createTask']>[0], 'id' | 'runId'>

export type RemotePlacementReservation = {
  link: RemoteRunLinkRow
  taskId: string
  requestKey: string
  create?: TaskCreation
  retryOf?: string
  retriesAttemptHere?: boolean
  /** Who is starting it, recorded as a local start records its Dispatch's creator. */
  creator: DispatchCreator
}

export function remotePlacementReservationValues(
  params: RemotePlacementReservation,
  task: TaskRow,
  link: RemoteRunLinkRow,
  creator: ReturnType<typeof resolveRemotePlacementCreator>
) {
  return [
    task.id,
    link.run_id,
    link.environment_id,
    link.conversation_id,
    params.requestKey,
    task.status,
    params.retriesAttemptHere ? null : (params.retryOf ?? null),
    creator.creatorOrcaSessionId,
    creator.creatorPaneKey,
    creator.creatorHandle,
    creator.creatorTurnSource
  ]
}
