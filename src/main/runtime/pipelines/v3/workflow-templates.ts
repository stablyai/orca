import type Database from '../../../sqlite/sync-database'
import {
  latestWorkflowRelease,
  listWorkflowReleases,
  readWorkflowReleaseAt,
  resolveWorkflowCommands
} from './workflow-release-store'
import { initializeWorkflowTemplateSchema } from './workflow-template-schema'
import {
  decodePipelineJson,
  digestPipelineJson,
  encodePipelineJson,
  type PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import {
  compileWorkflow,
  decodeWorkflowDraftDocument,
  decodeWorkflowDraftForCompilation,
  EMPTY_WORKFLOW_REGISTRY,
  workflowCompilerProfile
} from '../../../../shared/pipelines/v3/workflow-compiler'
import {
  WorkflowReleaseKey,
  workflowRevision,
  type WorkflowCompileExtensions,
  type WorkflowCompilerProfile,
  type WorkflowDraftDocument,
  type WorkflowEnvelope,
  type WorkflowRegistrySnapshot
} from '../../../../shared/pipelines/v3/workflow-contract'
import {
  diffWorkflowPlan,
  type WorkflowPreviewReceipt,
  type WorkflowPublishReceipt
} from '../../../../shared/pipelines/v3/workflow-preview'
import { workflowCommandStage } from '../../../../shared/pipelines/v3/workflow-command-profile'

export type WorkflowTemplatePorts = {
  profile: (id: string) => WorkflowCompilerProfile
  snapshot: (digest?: string) => WorkflowRegistrySnapshot
  extensions?: WorkflowCompileExtensions
  validateRelease?: (envelope: WorkflowEnvelope) => void
}

const nativePorts: WorkflowTemplatePorts = {
  profile: workflowCompilerProfile,
  snapshot: () => EMPTY_WORKFLOW_REGISTRY
}

const storedText = (value: unknown, error: string) => {
  if (typeof value !== 'string') {
    throw new Error(error)
  }
  return value
}

export class WorkflowTemplates {
  constructor(
    private readonly db: Database.Database,
    private readonly ports = nativePorts
  ) {
    initializeWorkflowTemplateSchema(db)
  }

  private write<T>(callback: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = callback()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private draftRow(projectId: string, draftId: string) {
    return this.db
      .prepare('SELECT body FROM pipeline_workflow_drafts WHERE project_id = ? AND draft_id = ?')
      .get(projectId, draftId)
  }

  loadDraft(
    projectId: string,
    draftId: string
  ): { jsonText: string; draft: WorkflowDraftDocument } {
    const jsonText = storedText(this.draftRow(projectId, draftId)?.body, 'pipeline_draft_not_found')
    return { jsonText, draft: decodeWorkflowDraftDocument(jsonText) }
  }

  listDrafts(projectId: string, after = '') {
    const ids = this.db
      .prepare(`
        SELECT draft_id FROM pipeline_workflow_drafts
        WHERE project_id = ? AND draft_id > ? ORDER BY draft_id LIMIT 51
      `)
      .all(projectId, after)
      .map(({ draft_id }) => storedText(draft_id, 'pipeline_draft_invalid'))
    return { draftIds: ids.slice(0, 50), ...(ids.length > 50 && { next: ids[49] }) }
  }

  listReleases(projectId: string, after?: { id: string; version: number }) {
    return listWorkflowReleases(this.db, projectId, after)
  }

  saveDraft(input: {
    projectId: string
    expectedRevision: number
    requestId: string
    jsonText: string
  }) {
    const { projectId, expectedRevision, requestId } = input
    const draft = decodeWorkflowDraftDocument(input.jsonText)
    if (draft.projectId !== projectId) {
      throw new Error('pipeline_template_project_mismatch')
    }
    const fingerprint = digestPipelineJson({
      kind: 'draft-save',
      expectedRevision,
      draftDigest: digestPipelineJson(draft)
    })
    return this.write(() => {
      const replay = this.requestReceipt(projectId, requestId, fingerprint)
      if (replay) {
        return { requestId, ...this.replayDraftSave(replay) }
      }
      const previous = this.draftRow(projectId, draft.draftId)
      const revision = previous
        ? decodeWorkflowDraftDocument(String(previous.body)).draftRevision
        : 0
      if (revision !== expectedRevision || (revision && draft.draftRevision !== revision)) {
        throw new Error('pipeline_draft_revision_conflict')
      }
      const saved = {
        ...draft,
        draftRevision: workflowRevision.parse(revision ? revision + 1 : draft.draftRevision)
      }
      const jsonText = encodePipelineJson(saved)
      this.db
        .prepare(`
        INSERT INTO pipeline_workflow_drafts (project_id, draft_id, body) VALUES (?, ?, ?)
        ON CONFLICT (project_id, draft_id) DO UPDATE SET body = excluded.body
      `)
        .run(projectId, draft.draftId, jsonText)
      this.rememberRequest(projectId, requestId, fingerprint, jsonText)
      return { requestId, jsonText, draft: saved }
    })
  }

  private replayDraftSave(text: string) {
    return { jsonText: text, draft: decodeWorkflowDraftDocument(text) }
  }

  private requestReceipt(projectId: string, requestId: string, fingerprint: string) {
    const row = this.db
      .prepare(`
      SELECT digest, receipt FROM pipeline_workflow_requests WHERE project_id = ? AND request_id = ?
    `)
      .get(projectId, requestId)
    if (row && row.digest !== fingerprint) {
      throw new Error('pipeline_request_conflict')
    }
    return row ? String(row.receipt) : undefined
  }

  private rememberRequest(
    projectId: string,
    requestId: string,
    fingerprint: string,
    receipt: string
  ) {
    this.db
      .prepare(`
      INSERT INTO pipeline_workflow_requests (project_id, request_id, digest, receipt) VALUES (?, ?, ?, ?)
    `)
      .run(projectId, requestId, fingerprint, receipt)
  }

  resolve(pin: { key: WorkflowReleaseKey; digest: string }) {
    const { key, digest } = pin
    WorkflowReleaseKey.parse(key)
    const release = readWorkflowReleaseAt(this.db, key.projectId, key.id, key.version)
    if (!release || release.digest !== digest) {
      throw new Error('pipeline_definition_digest_mismatch')
    }
    return release
  }

  private prepare(
    input: { projectId: string; draftId: string; expectedRevision: number },
    snapshotDigest?: string
  ) {
    const stored = this.loadDraft(input.projectId, input.draftId)
    if (stored.draft.draftRevision !== input.expectedRevision) {
      throw new Error('pipeline_draft_revision_conflict')
    }
    const draft = decodeWorkflowDraftForCompilation(stored.jsonText)
    const latest = latestWorkflowRelease(this.db, draft.projectId, draft.releaseId)
    const snapshot = draft.plan.stages.some(
      (stage) => stage.kind === 'operation' && !workflowCommandStage(stage)
    )
      ? this.ports.snapshot(snapshotDigest)
      : EMPTY_WORKFLOW_REGISTRY
    if (snapshotDigest !== undefined && snapshot.digest !== snapshotDigest) {
      throw new Error('pipeline_registry_snapshot_unavailable')
    }
    const envelope = compileWorkflow(
      draft,
      (latest?.key.version ?? 0) + 1,
      this.ports.profile(draft.compilerProfile),
      snapshot,
      this.ports.extensions,
      resolveWorkflowCommands(draft, (pin) => this.resolve(pin))
    )
    this.ports.validateRelease?.(envelope)
    const receipt: WorkflowPreviewReceipt = {
      projectId: draft.projectId,
      draftId: draft.draftId,
      draftRevision: draft.draftRevision,
      compilerProfile: draft.compilerProfile,
      registrySnapshotDigest: snapshot.digest,
      key: envelope.body.key,
      compiledDigest: envelope.digest
    }
    return { envelope, receipt, previous: latest?.envelope }
  }

  preview(input: { projectId: string; draftId: string; expectedRevision: number }) {
    const { envelope, receipt, previous } = this.prepare(input)
    const previewId = digestPipelineJson(receipt)
    this.db
      .prepare('INSERT OR IGNORE INTO pipeline_workflow_previews (id, body) VALUES (?, ?)')
      .run(previewId, encodePipelineJson(receipt))
    return {
      previewId,
      receipt,
      envelope,
      plan: envelope.body.plan,
      changes: diffWorkflowPlan(previous, envelope)
    }
  }

  publish(input: {
    projectId: string
    requestId: string
    previewId: string
  }): WorkflowPublishReceipt {
    const { projectId, requestId, previewId } = input
    const fingerprint = digestPipelineJson({ kind: 'publish', previewId })
    return this.write(() => {
      const replay = this.requestReceipt(projectId, requestId, fingerprint)
      const row = this.db
        .prepare('SELECT body FROM pipeline_workflow_previews WHERE id = ?')
        .get(previewId)
      const stored = storedText(row?.body, 'pipeline_preview_not_found')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only preview() inserts these canonical receipt records.
      const preview = decodePipelineJson(stored) as unknown as WorkflowPreviewReceipt
      if (preview.projectId !== projectId || digestPipelineJson(preview) !== previewId) {
        throw new Error('pipeline_preview_not_found')
      }
      if (replay) {
        return { requestId, preview }
      }
      const { envelope, receipt } = this.prepare(
        {
          projectId,
          draftId: preview.draftId,
          expectedRevision: preview.draftRevision
        },
        preview.registrySnapshotDigest
      )
      if (digestPipelineJson(receipt) !== previewId) {
        throw new Error('pipeline_preview_changed')
      }
      const key = receipt.key
      this.db
        .prepare(`
        INSERT INTO pipeline_workflow_releases (project_id, id, version, digest, envelope)
        VALUES (?, ?, ?, ?, ?)
      `)
        .run(key.projectId, key.id, key.version, envelope.digest, encodePipelineJson(envelope))
      this.rememberRequest(projectId, requestId, fingerprint, stored)
      return { requestId, preview }
    })
  }

  engineRun(runId: string): { requestDigest: string; data: unknown } | undefined {
    return readWorkflowEngineRun(this.db, runId)
  }

  reserveEngineRun(runId: string, requestDigest: string, body: PipelineJsonObject) {
    const text = encodePipelineJson(body)
    return this.write(() => {
      this.db
        .prepare(`
        INSERT OR IGNORE INTO pipeline_workflow_engine_runs (run_id, request_digest, body) VALUES (?, ?, ?)
      `)
        .run(runId, requestDigest, text)
      const row = this.engineRun(runId)!
      if (row.requestDigest !== requestDigest) {
        throw new Error('pipeline_request_conflict')
      }
      return row.data
    })
  }
}

export function readWorkflowEngineRun(db: Database.Database, runId: string) {
  const row = db
    .prepare('SELECT request_digest, body FROM pipeline_workflow_engine_runs WHERE run_id = ?')
    .get(runId)
  return (
    row && {
      requestDigest: String(row.request_digest),
      data: decodePipelineJson(String(row.body))
    }
  )
}
