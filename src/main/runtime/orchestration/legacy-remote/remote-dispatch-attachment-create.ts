import type { WorkerDispatchState, RemoteDispatchAttachmentRow } from '../db/orchestration-records'
import type { WorkerReadOnlyBaseline } from '../../../../shared/orchestration/workers/worker-readonly-contract'
import { OrchestrationError } from '../orchestration-error'
import { ensureMutationReceiptCapacity } from '../db/mutation-receipts/mutation-receipt-capacity'
import type { OrchestrationDb } from '../db/orchestration-db'
import { federatedStubHomeRunId } from '../db/contract-constants'
import { insertRemoteDispatchAttachmentRow } from '../db/dispatch-row-writer'
import { REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST } from '../db/row-column-lists'

export function createRemoteDispatchAttachment(
  this: OrchestrationDb,
  params: {
    dispatchId: string
    /** Absent from a v1.4.198 coordinator; replaced by a per-attachment stub Run. */
    runId?: string
    taskId: string
    homePeerFingerprint: string
    protocolVersion: number
    runtimeEpoch: string
    /** Child depth computed by the Run home; absent from an old client = 1 (fails closed). */
    depth?: number
    readonly?: boolean
    mutationReceipt: {
      callerFingerprint: string
      requestId: string
      method: string
      payloadHash: string
    }
  }
): RemoteDispatchAttachmentRow {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    if (params.homePeerFingerprint !== params.mutationReceipt.callerFingerprint) {
      throw new OrchestrationError(
        'resource_server_mismatch',
        'The authenticated Run-home peer does not match the attachment request.'
      )
    }
    const existingReceipt = this.getMutationReceipt(
      params.mutationReceipt.callerFingerprint,
      params.mutationReceipt.requestId
    )
    if (existingReceipt) {
      throw new OrchestrationError(
        existingReceipt.method === params.mutationReceipt.method &&
          existingReceipt.payload_hash === params.mutationReceipt.payloadHash
          ? 'operation_unknown'
          : 'request_mismatch',
        `Remote attachment request ${params.mutationReceipt.requestId} already exists.`
      )
    }
    const runId = params.runId ?? federatedStubHomeRunId(params.dispatchId)
    if (!runId.trim()) {
      throw new OrchestrationError('invalid_argument', 'Missing Run ID')
    }
    this.db
      .prepare(
        `INSERT OR IGNORE INTO runs (id, objective, home_database, consumer_generation, legacy)
         VALUES (?, ?, 'remote', 0, 0)`
      )
      .run(runId, `Coordinated from ${params.homePeerFingerprint}`)
    this.requireRun(runId)
    ensureMutationReceiptCapacity(this.db)
    this.db
      .prepare(
        `INSERT INTO mutation_receipts (
           caller_fingerprint, request_id, method, payload_hash, state, receipt
         ) VALUES (?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        params.mutationReceipt.callerFingerprint,
        params.mutationReceipt.requestId,
        params.mutationReceipt.method,
        params.mutationReceipt.payloadHash,
        JSON.stringify({ accepted: { dispatchId: params.dispatchId } })
      )
    insertRemoteDispatchAttachmentRow(this.db, {
      dispatchId: params.dispatchId,
      runId,
      taskId: params.taskId,
      homePeerFingerprint: params.homePeerFingerprint,
      protocolVersion: params.protocolVersion,
      runtimeEpoch: params.runtimeEpoch,
      depth: params.depth ?? 1,
      readonly: params.readonly
    })
    this.db.exec('COMMIT')
    return this.getRemoteDispatchAttachment(params.dispatchId) as RemoteDispatchAttachmentRow
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export function getRemoteDispatchAttachment(
  this: OrchestrationDb,
  dispatchId: string
): RemoteDispatchAttachmentRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The schema-pinned attachment projection returns RemoteDispatchAttachmentRow rows; the adapter exposes unknown.
  return this.db
    .prepare(
      `SELECT ${REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST} FROM remote_dispatch_attachments WHERE dispatch_id = ?`
    )
    .get(dispatchId) as RemoteDispatchAttachmentRow | undefined
}

/** The newest remote Dispatch this host runs for a Run whose home is another computer. */
export function findRemoteAttachmentForHomeRun(
  this: OrchestrationDb,
  runId: string
): RemoteDispatchAttachmentRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The schema-pinned attachment projection returns RemoteDispatchAttachmentRow rows; the adapter exposes unknown.
  return this.db
    .prepare(
      `SELECT ${REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST} FROM remote_dispatch_attachments
       WHERE home_run_id = ? ORDER BY rowid DESC LIMIT 1`
    )
    .get(runId) as RemoteDispatchAttachmentRow | undefined
}

export function recordRemoteAttachmentStage(
  this: OrchestrationDb,
  params: {
    dispatchId: string
    stage: string
    state?: WorkerDispatchState
    worktreeId?: string
    terminalHandle?: string
    setupState?: string
    effects?: unknown[]
    residualResources?: unknown[]
    lastError?: string
  }
): RemoteDispatchAttachmentRow {
  const current = this.getRemoteDispatchAttachment(params.dispatchId)
  if (!current) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Remote Dispatch ${params.dispatchId} was not found.`
    )
  }
  const nextState = params.state ?? current.state
  const isTerminal =
    nextState === 'succeeded' ||
    nextState === 'failed' ||
    nextState === 'stopped' ||
    nextState === 'abandoned'
  this.db
    .prepare(
      `UPDATE remote_dispatch_attachments
       SET stage = ?, state = ?, worktree_id = ?, terminal_handle = ?, setup_state = ?,
           effects = ?, residual_resources = ?, last_error = ?,
           settled_at = CASE WHEN ? = 1 THEN COALESCE(settled_at, datetime('now')) ELSE settled_at END,
           updated_at = datetime('now')
       WHERE dispatch_id = ?`
    )
    .run(
      params.stage,
      nextState,
      params.worktreeId ?? current.worktree_id,
      params.terminalHandle ?? current.terminal_handle,
      params.setupState ?? current.setup_state,
      params.effects ? JSON.stringify(params.effects) : current.effects,
      params.residualResources
        ? JSON.stringify(params.residualResources)
        : current.residual_resources,
      params.lastError ?? current.last_error,
      isTerminal ? 1 : 0,
      params.dispatchId
    )
  return this.getRemoteDispatchAttachment(params.dispatchId) as RemoteDispatchAttachmentRow
}

export function updateRemoteAttachmentSetupEvidence(
  this: OrchestrationDb,
  params: {
    dispatchId: string
    setupState: string
    effects: unknown[]
  }
): { attachment: RemoteDispatchAttachmentRow; changed: boolean } {
  const current = this.getRemoteDispatchAttachment(params.dispatchId)
  if (!current) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Remote Dispatch ${params.dispatchId} was not found.`
    )
  }
  const effects = JSON.stringify(params.effects)
  if (current.setup_state === params.setupState && current.effects === effects) {
    return { attachment: current, changed: false }
  }
  this.db
    .prepare(
      `UPDATE remote_dispatch_attachments
       SET setup_state = ?, effects = ?, updated_at = datetime('now')
       WHERE dispatch_id = ?`
    )
    .run(params.setupState, effects, params.dispatchId)
  return {
    attachment: this.getRemoteDispatchAttachment(params.dispatchId) as RemoteDispatchAttachmentRow,
    changed: true
  }
}

export function recordRemoteAttachmentReadOnlyBaseline(
  this: OrchestrationDb,
  dispatchId: string,
  baseline: WorkerReadOnlyBaseline
): void {
  this.db
    .prepare(
      `UPDATE remote_dispatch_attachments
       SET readonly_baseline = ?, updated_at = datetime('now')
       WHERE dispatch_id = ?`
    )
    .run(JSON.stringify(baseline), dispatchId)
}

export type RemoteDispatchAttachmentCreateMethods = {
  createRemoteDispatchAttachment: typeof createRemoteDispatchAttachment
  getRemoteDispatchAttachment: typeof getRemoteDispatchAttachment
  findRemoteAttachmentForHomeRun: typeof findRemoteAttachmentForHomeRun
  recordRemoteAttachmentStage: typeof recordRemoteAttachmentStage
  updateRemoteAttachmentSetupEvidence: typeof updateRemoteAttachmentSetupEvidence
  recordRemoteAttachmentReadOnlyBaseline: typeof recordRemoteAttachmentReadOnlyBaseline
}

export function attachRemoteDispatchAttachmentCreate(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createRemoteDispatchAttachment,
    getRemoteDispatchAttachment,
    findRemoteAttachmentForHomeRun,
    recordRemoteAttachmentStage,
    updateRemoteAttachmentSetupEvidence,
    recordRemoteAttachmentReadOnlyBaseline
  })
}
