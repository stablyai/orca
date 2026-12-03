import type Database from '../../../sqlite/sync-database'
import type { OperationDataCodec } from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import { OperationEffectFact } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import type {
  OperationIdentity,
  OperationReceipt,
  WorkflowOperationReconcileRequest
} from './pipeline-operation-contract'
import { operationSha256 } from './pipeline-operation-registry'
import {
  scopedOperationReceipt,
  workflowOperationReconcileSettlement
} from './workflow-operation-reconcile-history'
import type { WorkflowOperationSettlement } from './workflow-operation-store'

export { PIPELINE_OPERATION_STORE_OPS } from './pipeline-operation-contract'

export class PipelineOperationJournal {
  constructor(
    private readonly db: Database.Database,
    private readonly codec: OperationDataCodec
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS pipeline_operation_receipts (
        effect_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        invocation_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        target_key TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        revision INTEGER NOT NULL,
        receipt TEXT NOT NULL,
        UNIQUE (run_id, invocation_id),
        UNIQUE (run_id, request_id),
        UNIQUE (target_key, idempotency_key)
      );
      CREATE TABLE IF NOT EXISTS pipeline_operation_facts (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        fact TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS pipeline_operation_facts_run
        ON pipeline_operation_facts(run_id, sequence);
      CREATE TABLE IF NOT EXISTS pipeline_operation_reconcile_replies (
        run_id TEXT NOT NULL,
        effect_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        request TEXT NOT NULL,
        reply TEXT NOT NULL,
        PRIMARY KEY (run_id, effect_id, request_id)
      );
    `)
  }

  reserve(identity: OperationIdentity): { receipt: OperationReceipt; created: boolean } {
    const { invocation, request } = identity
    const { targetPin } = request
    const targetKey = this.codec.encode([targetPin.hostId, targetPin.namespace, targetPin.slot])
    const receipt: OperationReceipt = {
      identity,
      revision: 1,
      phase: 'reserved',
      disposition: 'unknown',
      reason: null,
      claim: null,
      execution: null,
      effect: { receiptId: `${invocation.effectId}:effect:1`, state: 'unknown', observation: null },
      acceptance: null
    }
    return this.transaction(() => {
      const insert = this.db
        .prepare(`
        INSERT OR IGNORE INTO pipeline_operation_receipts
          (effect_id, run_id, invocation_id, request_id, target_key, idempotency_key, revision, receipt)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      `)
        .run(
          invocation.effectId,
          invocation.runId,
          invocation.invocationId,
          invocation.requestId,
          targetKey,
          invocation.idempotencyKey,
          this.codec.encode(receipt)
        )
      if (insert.changes === 1) {
        this.append(receipt)
        return { receipt, created: true }
      }
      const prior = this.read(invocation.effectId)
      if (
        !prior ||
        prior.identity.requestText !== identity.requestText ||
        prior.identity.payloadDigest !== identity.payloadDigest ||
        this.codec.encode(prior.identity.invocation) !== this.codec.encode(invocation)
      ) {
        throw new Error('operation_request_conflict')
      }
      return { receipt: prior, created: false }
    })
  }

  read(effectId: string): OperationReceipt | undefined {
    const row = this.db
      .prepare('SELECT receipt FROM pipeline_operation_receipts WHERE effect_id = ?')
      .get(effectId)
    if (typeof row?.receipt !== 'string') {
      return undefined
    }
    const receipt: OperationReceipt = JSON.parse(row.receipt)
    return receipt
  }

  reconcileReply(scope: WorkflowOperationReconcileRequest): OperationReceipt | null | undefined {
    const row = this.db
      .prepare(`SELECT request, reply FROM pipeline_operation_reconcile_replies
        WHERE run_id = ? AND effect_id = ? AND request_id = ?`)
      .get(scope.runId, scope.effectId, scope.requestId)
    if (!row) {
      return undefined
    }
    if (row.request !== this.codec.encode(scope)) {
      throw new Error('pipeline_request_conflict')
    }
    return JSON.parse(String(row.reply))
  }

  recordReconcileReply(
    scope: WorkflowOperationReconcileRequest,
    settlement?: WorkflowOperationSettlement
  ) {
    const prior = this.reconcileReply(scope)
    if (prior !== undefined) {
      return prior
    }
    const receipt = scopedOperationReceipt(scope, this.read(scope.effectId))
    if (
      settlement &&
      (!receipt ||
        this.codec.encode(settlement) !==
          this.codec.encode(workflowOperationReconcileSettlement(scope, receipt.revision)))
    ) {
      throw new Error('pipeline_request_conflict')
    }
    this.db
      .prepare(`INSERT INTO pipeline_operation_reconcile_replies
        (run_id, effect_id, request_id, request, reply) VALUES (?, ?, ?, ?, ?)`)
      .run(
        scope.runId,
        scope.effectId,
        scope.requestId,
        this.codec.encode(scope),
        this.codec.encode(receipt ?? null)
      )
    return receipt ?? null
  }

  update(
    previous: OperationReceipt,
    patch: Partial<Omit<OperationReceipt, 'identity' | 'revision'>>
  ): OperationReceipt {
    const next = { ...previous, ...patch, revision: previous.revision + 1 }
    return this.transaction(() => {
      const changed = this.db
        .prepare(`
        UPDATE pipeline_operation_receipts SET revision = ?, receipt = ?
        WHERE effect_id = ? AND revision = ? AND receipt = ?
      `)
        .run(
          next.revision,
          this.codec.encode(next),
          previous.identity.invocation.effectId,
          previous.revision,
          this.codec.encode(previous)
        )
      if (changed.changes !== 1) {
        throw new Error('operation_receipt_conflict')
      }
      this.append(next)
      return next
    })
  }

  facts(
    runId: string,
    afterRevision: number,
    limit: number
  ): { revision: number; fact: OperationEffectFact }[] {
    if (
      !Number.isSafeInteger(afterRevision) ||
      afterRevision < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 256
    ) {
      throw new Error('operation_fact_page_invalid')
    }
    return this.db
      .prepare(`
      SELECT sequence, fact FROM pipeline_operation_facts
      WHERE run_id = ? AND sequence > ? ORDER BY sequence LIMIT ?
    `)
      .all(runId, afterRevision, limit)
      .map((row) => ({
        revision: Number(row.sequence),
        fact: OperationEffectFact.parse(JSON.parse(String(row.fact)))
      }))
  }

  private append(receipt: OperationReceipt): void {
    const { effectId, visitId, invocationId, attemptId, runId } = receipt.identity.invocation
    const payload = {
      effectId,
      visitId,
      invocationId,
      attemptId,
      state: receipt.effect.state,
      disposition: receipt.disposition
    }
    const fact: OperationEffectFact = {
      origin: 'pipeline-operation-effects',
      factId: operationSha256(this.codec.encode([effectId, receipt.revision])),
      runId,
      digest: operationSha256(this.codec.encode(payload)),
      payload
    }
    this.db
      .prepare('INSERT INTO pipeline_operation_facts (run_id, fact) VALUES (?, ?)')
      .run(runId, this.codec.encode(fact))
  }

  private transaction<T>(write: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = write()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
