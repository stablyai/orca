import { randomUUID } from 'node:crypto'
import type Database from '../../sqlite/sync-database'
import { pipelineV2Fingerprint } from '../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import {
  PipelineTriggerResult,
  isPipelineV3TriggerTarget,
  type PipelineTriggerResult as TriggerResult,
  type PipelineTriggerTarget
} from '../../../shared/pipelines/pipeline-trigger-contract'
import { pipelineV2CreationIdentity } from './v2/pipeline-v2-creation-id'
import { workflowStartIdentity } from './v3/workflow-native-run-binding'
import { workflowOperationRunId } from './v3/workflow-operation-admission'

export type PipelineTriggerIdentity =
  | { kind: 'manual'; requestId: string }
  | { kind: 'schedule'; automationId: string; scheduledFor: number }
  | {
      kind: 'github-pr'
      automationId: string
      ref: string
      eventKey: string
      occurredAt: number
      event: string
      headSha: string
    }

export type PipelineTriggerRequest = {
  target: PipelineTriggerTarget
  identity: PipelineTriggerIdentity
  deliveryId?: string
  project?: { addedAt: number; path: string }
}

export type PipelineTriggerReservation =
  | { kind: 'conflict' }
  | { kind: 'fresh'; admissionId: string; runId: string }
  | { kind: 'replay'; admissionId: string; result: TriggerResult }

export type PipelineTriggerJournalPort = {
  reserve(
    request: PipelineTriggerRequest
  ): PipelineTriggerReservation | Promise<PipelineTriggerReservation>
  settle(admissionId: string, result: TriggerResult): TriggerResult | Promise<TriggerResult>
}

function triggerKey({ target, identity }: PipelineTriggerRequest): string {
  switch (identity.kind) {
    case 'manual':
      return pipelineV2Fingerprint([identity.kind, target.definition.projectId, identity.requestId])
    case 'schedule':
      return pipelineV2Fingerprint([identity.kind, identity.automationId, identity.scheduledFor])
    case 'github-pr':
      return pipelineV2Fingerprint([
        identity.kind,
        identity.automationId,
        identity.ref,
        identity.eventKey
      ])
  }
}

export class PipelineTriggerJournal {
  constructor(private readonly db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS pipeline_schema (component TEXT PRIMARY KEY, version INTEGER NOT NULL);
      INSERT OR IGNORE INTO pipeline_schema (component, version) VALUES ('pipeline-triggers', 1);`)
    const version = db
      .prepare("SELECT version FROM pipeline_schema WHERE component='pipeline-triggers'")
      .get()
    if (version?.version !== 1) {
      throw new Error('pipeline_trigger_schema_unsupported')
    }
    db.exec(`CREATE TABLE IF NOT EXISTS pipeline_trigger_admissions (
      trigger_key TEXT PRIMARY KEY,
      admission_id TEXT NOT NULL UNIQUE,
      run_id TEXT NOT NULL UNIQUE,
      digest TEXT NOT NULL,
      request TEXT NOT NULL,
      settled TEXT
    );
    CREATE TABLE IF NOT EXISTS pipeline_trigger_deliveries (
      automation_id TEXT NOT NULL,
      delivery_id TEXT NOT NULL,
      trigger_key TEXT NOT NULL REFERENCES pipeline_trigger_admissions(trigger_key),
      PRIMARY KEY (automation_id, delivery_id)
    );`)
  }

  reserve({ deliveryId, ...request }: PipelineTriggerRequest): PipelineTriggerReservation {
    const key = triggerKey(request)
    const digest = pipelineV2Fingerprint(request)
    const deliveryScope =
      request.identity.kind === 'github-pr' && deliveryId
        ? { automationId: request.identity.automationId, deliveryId }
        : null
    return this.transaction((): PipelineTriggerReservation => {
      if (deliveryScope) {
        const delivery = this.db
          .prepare(
            'SELECT trigger_key FROM pipeline_trigger_deliveries WHERE automation_id=? AND delivery_id=?'
          )
          .get(deliveryScope.automationId, deliveryScope.deliveryId)
        if (delivery && delivery.trigger_key !== key) {
          return { kind: 'conflict' }
        }
      }
      const previous = this.db
        .prepare(
          'SELECT admission_id, run_id, digest, settled FROM pipeline_trigger_admissions WHERE trigger_key=?'
        )
        .get(key)
      if (previous && previous.digest !== digest) {
        return { kind: 'conflict' }
      }
      const admissionId = previous ? String(previous.admission_id) : `trigger:${randomUUID()}`
      const runId = previous
        ? String(previous.run_id)
        : isPipelineV3TriggerTarget(request.target)
          ? workflowOperationRunId(
              workflowStartIdentity(request.target.definition.projectId, admissionId)
            )
          : pipelineV2CreationIdentity(admissionId).id
      if (!previous) {
        this.db
          .prepare(
            'INSERT INTO pipeline_trigger_admissions (trigger_key,admission_id,run_id,digest,request) VALUES (?,?,?,?,?)'
          )
          .run(key, admissionId, runId, digest, JSON.stringify(request))
      }
      if (deliveryScope) {
        this.db
          .prepare(
            'INSERT OR IGNORE INTO pipeline_trigger_deliveries (automation_id,delivery_id,trigger_key) VALUES (?,?,?)'
          )
          .run(deliveryScope.automationId, deliveryScope.deliveryId, key)
      }
      return previous
        ? {
            kind: 'replay',
            admissionId,
            result:
              typeof previous.settled === 'string'
                ? PipelineTriggerResult.parse(JSON.parse(previous.settled))
                : { status: 'reconciliation_required', runId }
          }
        : { kind: 'fresh', admissionId, runId }
    })
  }

  settle(admissionId: string, result: TriggerResult): TriggerResult {
    return this.transaction(() => {
      const row = this.db
        .prepare('SELECT run_id, settled FROM pipeline_trigger_admissions WHERE admission_id=?')
        .get(admissionId)
      if (
        !row ||
        result.status === 'reconciliation_required' ||
        ('runId' in result && result.runId !== row.run_id)
      ) {
        throw new Error('pipeline_trigger_settlement_mismatch')
      }
      if (typeof row.settled === 'string') {
        return PipelineTriggerResult.parse(JSON.parse(row.settled))
      }
      this.db
        .prepare('UPDATE pipeline_trigger_admissions SET settled=? WHERE admission_id=?')
        .run(JSON.stringify(result), admissionId)
      return result
    })
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
