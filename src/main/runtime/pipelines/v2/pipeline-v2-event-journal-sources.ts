import type Database from '../../../sqlite/sync-database'
import {
  PipelineEventSourcePayload,
  type PipelineEventSourceOrigin
} from '../../../../shared/pipelines/v2/pipeline-event-stream-contract'
import { OperationEffectFact } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import { operationSha256 } from '../v3/pipeline-operation-registry'
import { parallelBranchView, type ParallelBranch } from '../v3/pipeline-parallel-state'

type SourceRow = { sequence: number; factId: string; payload: PipelineEventSourcePayload }

const pipelineEventSourceTables = {
  'pipeline-operation-effects': 'pipeline_operation_facts',
  resources: 'pipeline_resource_facts',
  parallel: 'pipeline_parallel_facts'
} as const satisfies Record<PipelineEventSourceOrigin, string>

const resourcePayload = PipelineEventSourcePayload.options[1]
const resourceSourcePayload = resourcePayload
  .omit({ action: true, kind: true })
  .extend({ kind: resourcePayload.shape.action })
  .strip()

export function readPipelineEventSourceRows(
  db: Database.Database,
  origin: PipelineEventSourceOrigin,
  runId: string,
  after: number,
  limit: number
): SourceRow[] {
  const table = pipelineEventSourceTables[origin]
  // The separately registered source journals can be absent or start writing after stream attach.
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table)) {
    return []
  }
  const filter = 'WHERE run_id = ? AND sequence > ? ORDER BY sequence LIMIT ?'
  switch (origin) {
    case 'pipeline-operation-effects':
      return db
        .prepare(`SELECT sequence, fact FROM pipeline_operation_facts ${filter}`)
        .all(runId, after, limit)
        .map((row) => {
          const fact = OperationEffectFact.parse(JSON.parse(String(row.fact)))
          if (fact.runId !== runId) {
            throw new Error('pipeline_cursor_scope_mismatch')
          }
          return {
            sequence: Number(row.sequence),
            factId: fact.factId,
            payload: { kind: 'operation', ...fact.payload }
          }
        })
    case 'resources':
      return db
        .prepare(`SELECT sequence, fact_id, payload FROM pipeline_resource_facts ${filter}`)
        .all(runId, after, limit)
        .map((row) => {
          const source = resourceSourcePayload.parse(JSON.parse(String(row.payload)))
          const { kind: action, ...fields } = source
          return {
            sequence: Number(row.sequence),
            factId: String(row.fact_id),
            payload: { kind: 'resource', action, ...fields }
          }
        })
    case 'parallel':
      return db
        .prepare(
          `SELECT sequence, visit_id, revision, branch FROM pipeline_parallel_facts ${filter}`
        )
        .all(runId, after, limit)
        .map((row) => {
          const sequence = Number(row.sequence)
          const visitId = String(row.visit_id)
          const branch: ParallelBranch = JSON.parse(String(row.branch))
          const { key, stageId, selected, state, reason, attempt, ownerInvocationId, disposition } =
            parallelBranchView(branch)
          return {
            sequence,
            factId: `parallel:${sequence}`,
            payload: {
              kind: 'parallel',
              branchId: operationSha256(JSON.stringify([runId, visitId, key])),
              stageId,
              visitId,
              branchRevision: Number(row.revision),
              selected,
              state,
              reason,
              attemptId: attempt?.attemptId ?? null,
              invocationId: attempt?.invocationId ?? null,
              ownerInvocationId,
              disposition: disposition?.kind ?? null
            }
          }
        })
  }
}
