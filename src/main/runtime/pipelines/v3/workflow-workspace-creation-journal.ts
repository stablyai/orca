import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import * as z from 'zod'
import type Database from '../../../sqlite/sync-database'
import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import { WorkflowWorkspaceStart } from '../../../../shared/pipelines/pipeline-contracts'
import { WorkflowJsonText } from '../../../../shared/pipelines/v3/workflow-contract'

const Workspace = lazyZodSchema(() => z.object({ id: z.string(), instanceId: z.string() }))
const Bound = { workspace: Workspace }
const Attempt = lazyZodSchema(() =>
  z.discriminatedUnion('state', [
    z.object({ state: z.literal('reserved') }),
    z.object({ ...Bound, state: z.literal('preparing') }),
    z.object({ ...Bound, state: z.literal('waiting_setup'), terminal: z.string() }),
    z.object({ ...Bound, state: z.literal('ready') }),
    z.object({ ...Bound, state: z.literal('setup_failed'), reason: z.string() }),
    z.object({ ...Bound, state: z.literal('setup_unknown'), reason: z.string() }),
    z.object({ ...Bound, state: z.literal('started'), runId: z.string() })
  ])
)
export type WorkflowWorkspaceAttempt = z.infer<typeof Attempt>

export class WorkflowWorkspaceCreationJournal {
  constructor(private readonly db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS pipeline_workflow_workspace_creates (
      id TEXT PRIMARY KEY, digest TEXT NOT NULL, attempt TEXT NOT NULL,
      release TEXT NOT NULL, start_payload TEXT
    )`)
  }

  read(id: string, digest: string): WorkflowWorkspaceAttempt | undefined {
    const row = this.record(id)
    if (row && row.digest !== digest) {
      throw new Error('pipeline_request_conflict')
    }
    return row?.attempt
  }

  record(id: string) {
    const row = this.db
      .prepare(
        'SELECT digest, attempt, release, start_payload FROM pipeline_workflow_workspace_creates WHERE id = ?'
      )
      .get(id)
    if (!row) {
      return undefined
    }
    return {
      digest: String(row.digest),
      attempt: Attempt.parse(JSON.parse(String(row.attempt))),
      release: WorkflowWorkspaceStart.shape.release.parse(JSON.parse(String(row.release))),
      inputs:
        typeof row.start_payload === 'string'
          ? WorkflowJsonText.parse(JSON.parse(row.start_payload))
          : undefined
    }
  }

  reserve(id: string, digest: string, start: WorkflowWorkspaceStart): boolean {
    return (
      this.db
        .prepare('INSERT OR IGNORE INTO pipeline_workflow_workspace_creates VALUES (?, ?, ?, ?, ?)')
        .run(
          id,
          digest,
          encodePipelineJson({ state: 'reserved' }),
          encodePipelineJson(start.release),
          JSON.stringify(start.inputs)
        ).changes === 1
    )
  }

  update(id: string, digest: string, from: WorkflowWorkspaceAttempt, to: WorkflowWorkspaceAttempt) {
    const result = this.db
      .prepare(`UPDATE pipeline_workflow_workspace_creates SET attempt = ?,
          start_payload = CASE WHEN ? THEN NULL ELSE start_payload END
        WHERE id = ? AND digest = ? AND attempt = ?`)
      .run(
        encodePipelineJson(to),
        to.state === 'started' ? 1 : 0,
        id,
        digest,
        encodePipelineJson(from)
      )
    if (result.changes !== 1) {
      throw new Error('pipeline_create_attempt_changed')
    }
  }
}
