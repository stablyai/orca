import type { OrchestrationDb } from '../orchestration-db'
import type { WorkerReportOutcome } from '../orchestration-records'
import {
  exposeAttemptObservationFact,
  type AttemptObservationStorageRow
} from '../attempt-observation-store'
import { pipelineCandidatePin } from './pipeline-candidate-pin'
import { pipelineDispatchBinding } from '../runs/pipeline-run-authority'
import { ATTEMPT_OBSERVATION_FACT_COLUMN_LIST } from '../row-column-lists'

export type WorkerReportObservation = {
  id: string
  authorityId: string
  homeReceivedAt: number
  responseBinding?: string
}

export function recordAcceptedReportFact(
  db: OrchestrationDb,
  {
    dispatchId,
    outcome,
    observation
  }: {
    dispatchId: string
    outcome: WorkerReportOutcome
    observation?: WorkerReportObservation
  }
): void {
  if (!observation) {
    return
  }
  const existing = db
    .getAttemptObservationFacts(dispatchId)
    .find((fact) => fact.id === observation.id)
  const previous =
    existing ??
    db.db
      .prepare(
        'SELECT MAX(sequence) AS sequence FROM attempt_observation_facts WHERE dispatch_id = ?'
      )
      .get(dispatchId)
  const sequence = typeof previous?.sequence === 'number' ? previous.sequence : -1
  const dispatch = db.getDispatchContextById(dispatchId)
  const pin = observation.id.startsWith('worker_report:') && pipelineCandidatePin(db, dispatchId)
  const candidatePin =
    pin && pin.digest && dispatch && pin.binding === pipelineDispatchBinding(dispatch)
      ? { ...pin, digest: pin.digest }
      : undefined
  db.recordAttemptObservation({
    id: observation.id,
    dispatchId,
    sequence: existing ? sequence : sequence + 1,
    authorityId: observation.authorityId,
    authorityClock: 'home',
    facet: 'worker_report',
    payload: {
      status: 'accepted',
      outcome,
      reportId: observation.id,
      ...(candidatePin ? { candidatePin } : {}),
      ...(observation.responseBinding ? { responseBinding: observation.responseBinding } : {})
    },
    sourceObservedAt: null,
    executionReceivedAt: null,
    homeReceivedAt: observation.homeReceivedAt
  })
}

export function acceptedWorkerReport(
  db: OrchestrationDb,
  dispatchId: string,
  outcome: WorkerReportOutcome,
  report: string | WorkerReportObservation
) {
  if (typeof report !== 'string') {
    const statement = db.db.prepare(
      `SELECT ${ATTEMPT_OBSERVATION_FACT_COLUMN_LIST}
       FROM attempt_observation_facts WHERE id = ? AND dispatch_id = ?`
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list projects the observation row type.
    const row = statement.get(report.id, dispatchId) as AttemptObservationStorageRow | undefined
    const fact = row && exposeAttemptObservationFact(row)
    return fact?.authorityId === report.authorityId && isAcceptedReport(fact, outcome)
      ? fact
      : undefined
  }
  return db
    .getAttemptObservationFacts(dispatchId)
    .find((fact) => fact.id.startsWith(report) && isAcceptedReport(fact, outcome))
}

function isAcceptedReport(
  fact: ReturnType<typeof exposeAttemptObservationFact>,
  outcome: WorkerReportOutcome
): boolean {
  return (
    fact.facet === 'worker_report' &&
    fact.authorityClock === 'home' &&
    fact.payload.status === 'accepted' &&
    fact.payload.outcome === outcome &&
    fact.id === fact.payload.reportId
  )
}
