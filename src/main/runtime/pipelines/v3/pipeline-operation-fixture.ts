import { randomUUID } from 'node:crypto'
import type Database from '../../../sqlite/sync-database'
import type {
  OperationDataCodec,
  OperationExecutor
} from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import {
  OperationObservation,
  type OperationTargetPin
} from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import type {
  OperationAdapter,
  OperationClaim,
  OperationIdentity,
  RegisteredOperation
} from './pipeline-operation-contract'
import { operationSha256 } from './pipeline-operation-registry'
import { registerReportOperation } from './pipeline-report-operation'

type FixtureScope = { hostId: string; workspaceInstanceId: string }

export class PipelineOperationReportFixture {
  constructor(
    private readonly db: Database.Database,
    private readonly codec: OperationDataCodec,
    private readonly scope: FixtureScope,
    private readonly verifyAtCommit: (identity: OperationIdentity, claim: OperationClaim) => boolean
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS fixture_reports (
        workspace_instance_id TEXT NOT NULL,
        key TEXT NOT NULL,
        instance_id TEXT NOT NULL,
        incarnation TEXT NOT NULL,
        content_digest TEXT NOT NULL,
        PRIMARY KEY (workspace_instance_id, key)
      );
      CREATE TABLE IF NOT EXISTS fixture_report_deliveries (
        workspace_instance_id TEXT NOT NULL,
        key TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        payload_digest TEXT NOT NULL,
        observation TEXT NOT NULL,
        PRIMARY KEY (workspace_instance_id, key, idempotency_key)
      );
    `)
  }

  target(key: string): OperationTargetPin {
    const report = this.read(key)
    return {
      hostId: this.scope.hostId,
      namespace: 'fixture.report',
      slot: { workspaceInstanceId: this.scope.workspaceInstanceId, key },
      expected: report
        ? {
            kind: 'existing',
            instanceId: String(report.instance_id),
            incarnation: String(report.incarnation)
          }
        : { kind: 'absent' }
    }
  }

  register(
    kind: 'read' | 'write',
    interpreter: OperationExecutor['interpreter'],
    installedInterpreter: string
  ): RegisteredOperation {
    return registerReportOperation(
      this.codec,
      this.adapter(),
      kind,
      interpreter,
      installedInterpreter
    )
  }

  private adapter(): OperationAdapter {
    return {
      supports: (target) =>
        target.namespace === 'fixture.report' &&
        target.hostId === this.scope.hostId &&
        target.slot.workspaceInstanceId === this.scope.workspaceInstanceId,
      targetIdempotency: true,
      apply: async (identity, claim, result, signal) =>
        this.deliver(identity, claim, result, signal),
      observe: async (identity) => this.delivery(identity)
    }
  }

  private read(key: string) {
    return this.db
      .prepare(`
      SELECT instance_id, incarnation, content_digest FROM fixture_reports
      WHERE workspace_instance_id = ? AND key = ?
    `)
      .get(this.scope.workspaceInstanceId, key)
  }

  private delivery(identity: OperationIdentity): OperationObservation | undefined {
    const { targetPin } = identity.request
    if (targetPin.namespace !== 'fixture.report') {
      throw new Error('operation_target_mismatch')
    }
    const row = this.db
      .prepare(`
      SELECT payload_digest, observation FROM fixture_report_deliveries
      WHERE workspace_instance_id = ? AND key = ? AND idempotency_key = ?
    `)
      .get(this.scope.workspaceInstanceId, targetPin.slot.key, identity.invocation.idempotencyKey)
    if (!row) {
      return undefined
    }
    if (row.payload_digest !== identity.payloadDigest) {
      throw new Error('operation_idempotency_conflict')
    }
    return OperationObservation.parse(JSON.parse(String(row.observation)))
  }

  private deliver(
    identity: OperationIdentity,
    claim: OperationClaim,
    result: Record<string, unknown>,
    signal?: AbortSignal
  ): OperationObservation {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const observation = this.commit(identity, claim, result, signal)
      this.db.exec('COMMIT')
      return observation
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private commit(
    identity: OperationIdentity,
    claim: OperationClaim,
    result: Record<string, unknown>,
    signal?: AbortSignal
  ): OperationObservation {
    const prior = this.delivery(identity)
    if (prior) {
      return prior
    }
    const { targetPin, inputs, intent } = identity.request
    if (targetPin.namespace !== 'fixture.report') {
      throw new Error('operation_target_mismatch')
    }
    const { key } = targetPin.slot
    const targetReceiptId = randomUUID()
    const outputMatchesInput = this.codec.encode(inputs) === this.codec.encode(result)
    const observation: OperationObservation = {
      state: 'not_applied',
      targetReceiptId,
      payloadDigest: identity.payloadDigest,
      observed: null,
      observedContentDigest: null,
      postconditions: { outputMatchesInput }
    }
    if (
      signal?.aborted ||
      !this.verifyAtCommit(identity, claim) ||
      this.codec.encode(this.target(key)) !== this.codec.encode(targetPin)
    ) {
      throw new Error('operation_fence_unavailable')
    }
    if (outputMatchesInput && intent === 'write' && targetPin.expected.kind === 'absent') {
      const instanceId = randomUUID()
      const contentDigest = operationSha256(this.codec.encode(inputs.text))
      this.db
        .prepare(`
        INSERT INTO fixture_reports (workspace_instance_id, key, instance_id, incarnation, content_digest)
        VALUES (?, ?, ?, '1', ?)
      `)
        .run(this.scope.workspaceInstanceId, key, instanceId, contentDigest)
      const readback = this.read(key)
      observation.state = 'applied'
      observation.observed = { instanceId, incarnation: '1' }
      observation.observedContentDigest =
        typeof readback?.content_digest === 'string' ? readback.content_digest : null
      observation.postconditions.ownedReportReadback =
        readback?.instance_id === instanceId &&
        readback.incarnation === '1' &&
        readback.content_digest === contentDigest
    } else if (outputMatchesInput && intent === 'read' && targetPin.expected.kind === 'existing') {
      const { instanceId, incarnation } = targetPin.expected
      const readback = this.read(key)
      observation.observed = { instanceId, incarnation }
      observation.observedContentDigest =
        typeof readback?.content_digest === 'string' ? readback.content_digest : null
      observation.postconditions.pinnedReportReadback =
        readback?.instance_id === instanceId &&
        readback.incarnation === incarnation &&
        typeof readback.content_digest === 'string'
    }
    this.db
      .prepare(`
      INSERT INTO fixture_report_deliveries (workspace_instance_id, key, idempotency_key, payload_digest, observation)
      VALUES (?, ?, ?, ?, ?)
    `)
      .run(
        this.scope.workspaceInstanceId,
        key,
        identity.invocation.idempotencyKey,
        identity.payloadDigest,
        this.codec.encode(observation)
      )
    return observation
  }
}
