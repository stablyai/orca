import type Database from '../../../sqlite/sync-database'
import type { ParallelBranchSelector } from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import { PipelineEventFactLink } from '../../../../shared/pipelines/v2/pipeline-event-stream-contract'
import { operationSha256 } from './pipeline-operation-registry'
import type { ParallelEncode } from './pipeline-parallel-inputs'
import {
  parallelBranchView,
  type ParallelAttempt,
  type ParallelBranch
} from './pipeline-parallel-state'

export class ParallelFactJournal {
  constructor(
    private readonly db: Database.Database,
    private readonly encode: ParallelEncode
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS pipeline_parallel_facts (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        visit_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        attempt_id TEXT,
        branch TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS pipeline_parallel_facts_run
        ON pipeline_parallel_facts (run_id, sequence);
      CREATE INDEX IF NOT EXISTS pipeline_parallel_facts_attempt
        ON pipeline_parallel_facts (run_id, visit_id, attempt_id, sequence);
    `)
  }

  receipt(selector: ParallelBranchSelector): ParallelAttempt | undefined {
    const { scope } = selector
    const row = this.db
      .prepare(`
      SELECT branch FROM pipeline_parallel_facts
      WHERE run_id = ? AND visit_id = ? AND attempt_id = ?
      ORDER BY sequence DESC LIMIT 1
    `)
      .get(scope.runId, scope.visitId, selector.attemptId)
    if (typeof row?.branch !== 'string') {
      return undefined
    }
    const branch: ParallelBranch = JSON.parse(row.branch)
    const attempt = branch.attempt
    if (!attempt || this.encode(attempt.selector) !== this.encode(selector)) {
      throw new Error('pipeline_parallel_attempt_changed')
    }
    return attempt
  }

  facts(runId: string, after: number, limit: number) {
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 256
    ) {
      throw new Error('pipeline_parallel_fact_page_invalid')
    }
    return this.db
      .prepare(`
      SELECT sequence, visit_id, revision, branch FROM pipeline_parallel_facts
      WHERE run_id = ? AND sequence > ? ORDER BY sequence LIMIT ?
    `)
      .all(runId, after, limit)
      .map((row) => {
        const sequence = Number(row.sequence)
        const branch: ParallelBranch = JSON.parse(String(row.branch))
        const {
          key,
          stageId,
          selected,
          state,
          desiredPinDigest,
          reason,
          attempt,
          disposition,
          ownerInvocationId
        } = parallelBranchView(branch)
        const payload = {
          key,
          stageId,
          selected,
          state,
          desiredPinDigest,
          reason,
          visitId: String(row.visit_id),
          revision: Number(row.revision),
          attemptId: attempt?.attemptId ?? null,
          invocationId: attempt?.invocationId ?? null,
          ...(ownerInvocationId ? { ownerInvocationId } : {}),
          disposition: disposition?.kind ?? null
        }
        return {
          sequence,
          ...PipelineEventFactLink.parse({
            origin: 'parallel',
            factId: `parallel:${sequence}`,
            runId,
            digest: operationSha256(this.encode(payload))
          }),
          payload
        }
      })
  }

  append(runId: string, visitId: string, revision: number, changed: ParallelBranch[]): void {
    const insert = this.db.prepare(
      'INSERT INTO pipeline_parallel_facts (run_id, visit_id, revision, attempt_id, branch) VALUES (?, ?, ?, ?, ?)'
    )
    for (const branch of changed) {
      insert.run(
        runId,
        visitId,
        revision,
        branch.attempt?.selector.attemptId ?? null,
        JSON.stringify(branch)
      )
    }
  }
}
