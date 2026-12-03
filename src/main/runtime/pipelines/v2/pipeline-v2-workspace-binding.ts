import type Database from '../../../sqlite/sync-database'
import type {
  PipelineV2Admission,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'

function workspaceCommandDigest(
  db: Database.Database,
  run: Pick<PipelineV2Admission, 'id' | 'workspace' | 'definition'>
) {
  const { workspace } = run
  const row = db
    .prepare(`
    SELECT json_extract(body, '$.digest') AS digest
    FROM pipeline_workflow_engine_runs
    WHERE run_id = ?
      AND json_extract(body, '$.admission.id') = ?
      AND json_extract(body, '$.admission.definition.digest') = ?
      AND json_extract(body, '$.admission.workspace.instanceId') = ?
      AND json_extract(body, '$.admission.workspace.id') = ?
      AND json_extract(body, '$.admission.workspace.projectId') = ?
      AND json_extract(body, '$.admission.workspace.hostId') = 'local'
      AND (
        json_extract(body, '$.entryTarget.namespace') = 'workspace'
        OR json_extract(body, '$.model.commandTarget.namespace') = 'workspace'
      )
  `)
    .get(
      run.id,
      run.id,
      run.definition.digest,
      workspace.instanceId,
      workspace.id,
      workspace.projectId
    )
  return typeof row?.digest === 'string' ? row.digest : undefined
}

function releaseCompletedCommandWorkspace(
  db: Database.Database,
  previous: PipelineV2Run,
  next: PipelineV2Admission
) {
  if (
    (previous.state !== 'completed' && previous.state !== 'failed') ||
    previous.activeInvocationId ||
    previous.workspace.instanceId !== next.workspace.instanceId ||
    previous.workspace.id !== next.workspace.id ||
    previous.workspace.projectId !== next.workspace.projectId ||
    previous.workspace.hostId !== 'local' ||
    next.workspace.hostId !== 'local'
  ) {
    return false
  }
  const digest = workspaceCommandDigest(db, next)
  if (!digest || workspaceCommandDigest(db, previous) !== digest) {
    return false
  }
  // Retain history by Run ID while transferring the workspace's unique journal slot.
  const { changes } = db
    .prepare('UPDATE pipeline_runs_v2 SET instance_id = ? WHERE id = ? AND instance_id = ?')
    .run(`command-history:${previous.id}`, previous.id, next.workspace.instanceId)
  return changes === 1
}

export function claimPipelineV2Workspace(
  db: Database.Database,
  next: PipelineV2Admission,
  readRun: (id: string) => PipelineV2Run
) {
  const instanceId = next.workspace.instanceId
  const legacy = db.prepare('SELECT id FROM pipeline_runs WHERE instance_id = ?').get(instanceId)
  const current = db
    .prepare('SELECT id FROM pipeline_runs_v2 WHERE instance_id = ?')
    .get(instanceId)
  if (
    legacy ||
    (typeof current?.id === 'string' &&
      !releaseCompletedCommandWorkspace(db, readRun(current.id), next))
  ) {
    throw new Error('pipeline_workspace_already_bound')
  }
}
