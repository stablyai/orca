import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerStartContext } from '../../rpc/methods/orchestration/worker/worker-start-method'
import type { PipelineStageStateRecord } from '../db/charts/chart-store-types'
import { settleActiveDispatchesForTask } from '../db/dispatch-context/dispatch-completion'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { DecisionGateRow } from '../db/orchestration-records'
import type { ChartSeatWorkerLauncher } from './chart-seat-launcher'
import { notifyChartRunChanged } from './chart-run-events'
import { reopenAndRelaunchUpstream } from './pipeline-gate-controller'

function findTransitionByGateId(
  db: OrchestrationDb,
  gateId: string
): PipelineStageStateRecord | null {
  const raw = db.db
    .prepare(
      `SELECT run_id, edge_id, trigger_dispatch_id, decision, reject_count, gate_id, created_at
       FROM orchestration_pipeline_stage_state
       WHERE gate_id = ? LIMIT 1`
    )
    .get(gateId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches expected row.
  const row = raw as
    | {
        run_id: string
        edge_id: string
        trigger_dispatch_id: string
        decision: PipelineStageStateRecord['decision']
        reject_count: number
        gate_id: string | null
        created_at: string
      }
    | undefined
  return row
    ? {
        runId: row.run_id,
        edgeId: row.edge_id,
        triggerDispatchId: row.trigger_dispatch_id,
        decision: row.decision,
        rejectCount: row.reject_count,
        gateId: row.gate_id,
        createdAt: row.created_at
      }
    : null
}

export async function onChartDecisionGateResolved(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  gate: DecisionGateRow,
  options?: { launcher?: ChartSeatWorkerLauncher; ctx?: WorkerStartContext }
): Promise<void> {
  if (!db.hasAnyRunBlueprints()) {
    return
  }
  const stageRow = findTransitionByGateId(db, gate.id)
  if (!stageRow) {
    return
  }
  const runBlueprint = db.getRunBlueprint(stageRow.runId)
  if (!runBlueprint) {
    return
  }
  const edge = runBlueprint.blueprint.edges.find((e) => e.id === stageRow.edgeId)
  if (!edge) {
    return
  }
  const downstreamBinding = db.getSeatBinding(stageRow.runId, edge.target)
  const resolution = (gate.resolution ?? '').trim()

  if (resolution === 'Accept and continue') {
    if (downstreamBinding) {
      db.upsertSeatBinding({
        runId: stageRow.runId,
        seatId: downstreamBinding.seatId,
        taskId: downstreamBinding.taskId,
        dispatchId: downstreamBinding.dispatchId,
        agentHandle: downstreamBinding.agentHandle,
        orcaSessionId: downstreamBinding.orcaSessionId,
        status: 'running'
      })
      const targetMailbox = downstreamBinding.dispatchId
        ? `dispatch:${downstreamBinding.dispatchId}`
        : downstreamBinding.agentHandle
      if (targetMailbox) {
        const msg = db.insertMessage({
          runId: stageRow.runId,
          from: db.getRun(stageRow.runId)?.coordinator_handle ?? `run:${stageRow.runId}`,
          to: targetMailbox,
          subject: 'Quality gate override: Accept and continue',
          body: `The user resolved gate ${gate.id} with "Accept and continue". Proceed with completing your stage.`,
          type: 'status',
          priority: 'high'
        })
        runtime.notifyMessageArrived(msg.to_handle, msg.type)
      }
    }
  } else if (resolution === 'Retry upstream once more') {
    await reopenAndRelaunchUpstream({
      runtime,
      db,
      runId: stageRow.runId,
      downstreamSeatId: edge.target,
      downstreamTaskId: gate.task_id,
      downstreamDispatchId: stageRow.triggerDispatchId,
      upstreamSeatId: edge.source,
      feedback: `User escalated decision gate (${gate.id}) resolved as "Retry upstream once more". Address prior quality feedback and re-submit.`,
      options
    })
  } else {
    settleActiveDispatchesForTask(db, gate.task_id, 'failed', 'Pipeline stopped at quality gate.')
    db.updateTaskStatus(gate.task_id, 'failed')
    if (downstreamBinding) {
      db.upsertSeatBinding({
        runId: stageRow.runId,
        seatId: downstreamBinding.seatId,
        taskId: downstreamBinding.taskId,
        dispatchId: downstreamBinding.dispatchId,
        agentHandle: downstreamBinding.agentHandle,
        orcaSessionId: downstreamBinding.orcaSessionId,
        status: 'vacant'
      })
    }
  }

  notifyChartRunChanged(db, stageRow.runId)
}
