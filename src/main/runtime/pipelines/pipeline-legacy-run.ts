import { randomUUID } from 'node:crypto'
import type * as z from 'zod'
import {
  type PipelineCreate,
  PipelineMutation,
  type PipelineRun
} from '../../../shared/pipelines/pipeline-contracts'
import type Database from '../../sqlite/sync-database'
import { pipelineDigest } from './pipeline-digest'
import { readPipelineRequestReceipt } from './pipeline-request-receipts'
import { transitionPipeline } from './pipeline-state'

export function listLegacyPipelineRuns(db: Database.Database, view: 'recent' | 'pending') {
  return db
    .prepare(
      view === 'pending'
        ? "SELECT data FROM pipeline_runs WHERE json_extract(data, '$.state') NOT IN ('ready_for_review', 'failed') ORDER BY rowid"
        : 'SELECT data FROM pipeline_runs ORDER BY rowid DESC LIMIT 50'
    )
    .all()
    .map((row): PipelineRun => JSON.parse(String(row.data)))
}

export function createLegacyPipelineRun(
  db: Database.Database,
  parsed: z.infer<typeof PipelineCreate>,
  boundToV2: (instanceId: string) => boolean
): PipelineRun {
  const count = db
    .prepare(
      `SELECT (SELECT count(*) FROM pipeline_runs WHERE json_extract(data, '$.state') NOT IN ('ready_for_review', 'failed')) +
        (SELECT count(*) FROM pipeline_runs_v2 WHERE json_extract(data, '$.state') NOT IN ('completed', 'failed')) AS count`
    )
    .get()
  if (Number(count?.count) >= 50) {
    throw new Error('pipeline_active_run_limit')
  }
  const existing = db
    .prepare('SELECT id FROM pipeline_runs WHERE instance_id = ?')
    .get(parsed.workspace.instanceId)
  if (existing || boundToV2(parsed.workspace.instanceId)) {
    throw new Error('pipeline_workspace_already_bound')
  }
  const run: PipelineRun = {
    id: randomUUID(),
    workspace: parsed.workspace,
    profile: parsed.profile,
    definitionDigest: pipelineDigest(parsed.profile),
    provider: parsed.provider,
    checkSnapshot: parsed.checkSnapshot,
    baseCommit: parsed.baseCommit,
    task: parsed.task,
    revision: 0,
    state: parsed.waitForSetup ? 'waiting_setup' : 'running',
    ...(parsed.waitForSetup ? { setupHold: {} } : {}),
    stage: 'plan',
    fixCycles: 0,
    artifacts: []
  }
  db.prepare('INSERT INTO pipeline_runs (id, instance_id, data) VALUES (?, ?, ?)').run(
    run.id,
    run.workspace.instanceId,
    JSON.stringify(run)
  )
  return run
}

export function commitLegacyPipelineRequest(
  db: Database.Database,
  id: string,
  payload: unknown,
  apply: () => PipelineRun
): PipelineRun {
  const digest = pipelineDigest(payload)
  db.exec('BEGIN IMMEDIATE')
  try {
    const existing = readPipelineRequestReceipt(db, id, digest)
    const result = existing ?? apply()
    if (!existing) {
      db.prepare('INSERT INTO pipeline_requests (id, digest, result) VALUES (?, ?, ?)').run(
        id,
        digest,
        JSON.stringify(result)
      )
    }
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function mutateLegacyPipelineRun(
  db: Database.Database,
  id: string,
  input: unknown,
  readRun: () => PipelineRun
): PipelineRun {
  const mutation = PipelineMutation.parse(input)
  return commitLegacyPipelineRequest(db, mutation.requestId, { id, ...mutation }, () => {
    const run = readRun()
    if (run.revision !== mutation.expectedRevision) {
      throw new Error('pipeline_revision_conflict')
    }
    const next = transitionPipeline(run, mutation.command)
    next.revision++
    db.prepare('UPDATE pipeline_runs SET data = ? WHERE id = ?').run(JSON.stringify(next), id)
    return next
  })
}

export function replayLegacyPipelineMutation(db: Database.Database, id: string, input: unknown) {
  const parsed = PipelineMutation.parse(input)
  return readPipelineRequestReceipt(db, parsed.requestId, pipelineDigest({ id, ...parsed }))
}
