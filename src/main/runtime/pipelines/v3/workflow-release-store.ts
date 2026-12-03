import type Database from '../../../sqlite/sync-database'
import {
  decodePipelineJson,
  digestPipelineJson,
  encodePipelineJson,
  pipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import {
  verifyWorkflowEnvelope,
  workflowUsesRetiredChecks
} from '../../../../shared/pipelines/v3/workflow-compiler'
import {
  WorkflowReleaseKey,
  type WorkflowCommandReleases,
  type WorkflowDraft,
  type WorkflowEnvelope
} from '../../../../shared/pipelines/v3/workflow-contract'
import type { WorkflowRunPin } from '../../../../shared/pipelines/v3/workflow-preview'
import type { WorkflowReleaseSummary } from '../../../../shared/pipelines/v3/workflow-release-summary'

function readReleaseRow(projectId: string, id: unknown, row: Record<string, unknown>) {
  const key = WorkflowReleaseKey.parse({ schemaVersion: 3, projectId, id, version: row.version })
  const digest = String(row.digest)
  const envelope = decodePipelineJson(String(row.envelope))
  if (pipelineJsonObject(envelope) && workflowUsesRetiredChecks(envelope.body)) {
    if (
      !pipelineJsonObject(envelope.body) ||
      encodePipelineJson(envelope.body.key ?? null) !== encodePipelineJson(key) ||
      envelope.digest !== digest ||
      digestPipelineJson(envelope.body) !== digest
    ) {
      throw new Error('pipeline_definition_digest_mismatch')
    }
    return { key, digest, envelope: undefined }
  }
  return { key, digest, envelope: verifyWorkflowEnvelope(envelope, { key, digest }) }
}

function workflowReleaseRow(
  db: Database.Database,
  projectId: string,
  id: string,
  version?: number
) {
  const base =
    'SELECT version, digest, envelope FROM pipeline_workflow_releases WHERE project_id = ? AND id = ?'
  const row =
    version === undefined
      ? db.prepare(`${base} ORDER BY version DESC LIMIT 1`).get(projectId, id)
      : db.prepare(`${base} AND version = ?`).get(projectId, id, version)
  return row && readReleaseRow(projectId, id, row)
}

export function readWorkflowReleaseAt(
  db: Database.Database,
  projectId: string,
  id: string,
  version: number
) {
  const row = workflowReleaseRow(db, projectId, id, version)
  if (row && !row.envelope) {
    throw new Error('pipeline_check_stage_retired')
  }
  return row?.envelope
}

export function latestWorkflowRelease(db: Database.Database, projectId: string, id: string) {
  return workflowReleaseRow(db, projectId, id)
}

export function listWorkflowReleases(
  db: Database.Database,
  projectId: string,
  after?: { id: string; version: number }
) {
  const rows = db
    .prepare(`
    SELECT id, version, digest, envelope FROM pipeline_workflow_releases
    WHERE project_id = ? AND (id, -version) > (?, ?)
    ORDER BY id, version DESC LIMIT 51
  `)
    .all(projectId, after?.id ?? '', -(after?.version ?? 0))
  const releases = rows.slice(0, 50).map((row): WorkflowReleaseSummary => {
    const { key, digest, envelope } = readReleaseRow(projectId, row.id, row)
    const body = envelope?.body
    return {
      key,
      digest,
      stageCount: body?.plan.stages.length ?? 0,
      ...(body?.commands && { commandStageIds: Object.keys(body.commands) })
    }
  })
  const last = releases.at(-1)
  return {
    releases,
    ...(rows.length > 50 && last && { next: { id: last.key.id, version: last.key.version } })
  }
}

export function resolveWorkflowCommands(
  draft: WorkflowDraft,
  resolve: (pin: WorkflowRunPin) => WorkflowEnvelope
): WorkflowCommandReleases | undefined {
  if (!draft.commands) {
    return undefined
  }
  return Object.fromEntries(
    Object.entries(draft.commands).map<[string, WorkflowCommandReleases[string]]>(
      ([id, command]) => {
        if (command.kind === 'inline') {
          return [id, { definition: command.definition }]
        }
        if (command.key.projectId !== draft.projectId) {
          throw new Error('pipeline_template_project_mismatch')
        }
        const { body } = resolve(command)
        if (!body.commands || !Object.hasOwn(body.commands, command.stageId)) {
          throw new Error('pipeline_command_reference_unavailable')
        }
        return [id, { definition: body.commands[command.stageId].definition, reference: command }]
      }
    )
  )
}
