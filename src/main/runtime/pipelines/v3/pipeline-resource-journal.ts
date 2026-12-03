import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { createHash } from 'node:crypto'
import * as z from 'zod'
import {
  ResourceAttempt,
  ResourceClaim,
  ResourceEffectOutcome,
  type ResourceAcquireResult,
  type ResourceReleaseResult,
  type ResourceUnsupported,
  type ResourceVerifyResult
} from '../../../../shared/pipelines/v3/pipeline-v3-resource-contracts'
import {
  PipelineResourceId,
  TargetPin,
  targetSlotKey
} from '../../../../shared/pipelines/v3/pipeline-v3-target'
import type Database from '../../../sqlite/sync-database'
import { initializePipelineResourceSchema } from './pipeline-resource-schema'

const PipelineResourceFactPayload = lazyZodSchema(() =>
  z.strictObject({
    kind: z.enum(['resource', 'cleanup']),
    state: z.enum([
      'held',
      'unknown',
      'released',
      'removed',
      'not_owned',
      'target_changed',
      'resource_conflict',
      'resource_claim_stale'
    ]),
    hostId: PipelineResourceId,
    namespace: z.enum(TargetPin.options.map((option) => option.shape.namespace.value)),
    invocationId: PipelineResourceId,
    effectId: PipelineResourceId,
    attemptId: PipelineResourceId,
    outcome: z.enum(['unknown', 'not_applied', 'applied']).optional()
  })
)
type PipelineResourceFactPayload = z.infer<typeof PipelineResourceFactPayload>

type ClaimRow = {
  claim: ResourceClaim
  state: 'held' | 'unknown' | 'released'
  outcome?: string
}

export type JournalAcquireResult = Exclude<ResourceAcquireResult, ResourceUnsupported>

export class PipelineResourceJournal {
  constructor(readonly db: Database.Database) {
    this.write(() => initializePipelineResourceSchema(db))
  }

  write<T>(operation: () => T): T {
    const nested = this.db.isTransaction
    if (!nested) {
      this.db.exec('BEGIN IMMEDIATE')
    }
    try {
      const result = operation()
      if (!nested) {
        this.db.exec('COMMIT')
      }
      return result
    } catch (error) {
      if (!nested && this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
      throw error
    }
  }

  preflight(owner: ResourceAttempt, target: TargetPin): JournalAcquireResult | undefined {
    const slot = targetSlotKey(target)
    const attempt = JSON.stringify(ResourceAttempt.parse(owner))
    const prior = this.readClaim(
      this.db
        .prepare('SELECT claim, state, outcome FROM pipeline_resource_claims WHERE attempt_key = ?')
        .get(attempt)
    )
    if (prior) {
      if (JSON.stringify(prior.claim.target) !== JSON.stringify(TargetPin.parse(target))) {
        return { code: 'resource_claim_stale' }
      }
      if (prior.state === 'released') {
        return { code: 'resource_claim_stale' }
      }
      return prior.state === 'unknown'
        ? { code: 'effect_unknown' }
        : { code: 'acquired', claim: prior.claim }
    }
    const active = this.db
      .prepare(
        "SELECT fence FROM pipeline_resource_claims WHERE slot_key = ? AND state != 'released'"
      )
      .get(slot)
    return active ? { code: 'resource_conflict' } : undefined
  }

  acquire(owner: ResourceAttempt, target: TargetPin): JournalAcquireResult {
    return this.write(() => {
      const prior = this.preflight(owner, target)
      if (prior) {
        return prior
      }
      const identity = { owner: ResourceAttempt.parse(owner), target: TargetPin.parse(target) }
      const inserted = this.db
        .prepare(
          "INSERT INTO pipeline_resource_claims (slot_key, attempt_key, claim, state) VALUES (?, ?, '', 'held')"
        )
        .run(targetSlotKey(target), JSON.stringify(identity.owner))
      const claim = ResourceClaim.parse({ ...identity, fence: Number(inserted.lastInsertRowid) })
      this.db
        .prepare('UPDATE pipeline_resource_claims SET claim = ? WHERE fence = ?')
        .run(JSON.stringify(claim), claim.fence)
      this.fact(`claim:${claim.fence}:held`, claim, { kind: 'resource', state: 'held' })
      return { code: 'acquired', claim }
    })
  }

  verify(claim: ResourceClaim): ResourceVerifyResult {
    const row = this.exactClaim(claim)
    if (!row || row.state === 'released') {
      return { code: 'resource_claim_stale' }
    }
    return row.state === 'unknown' ? { code: 'effect_unknown' } : { code: 'verified' }
  }

  hasClaim(claim: ResourceClaim): boolean {
    return Boolean(this.exactClaim(claim))
  }

  release(claim: ResourceClaim, outcome: ResourceEffectOutcome): ResourceReleaseResult {
    return this.write(() => {
      const row = this.exactClaim(claim)
      const canonicalOutcome = JSON.stringify(ResourceEffectOutcome.parse(outcome))
      if (!row) {
        return { code: 'resource_claim_stale' }
      }
      if (row.state === 'released') {
        return { code: row.outcome === canonicalOutcome ? 'released' : 'resource_claim_stale' }
      }
      if (outcome.state === 'unknown') {
        if (row.state === 'held') {
          this.update(claim.fence, 'unknown', canonicalOutcome)
          this.fact(`claim:${claim.fence}:unknown`, claim, { kind: 'resource', state: 'unknown' })
        }
        return { code: 'effect_unknown' }
      }
      this.update(claim.fence, 'released', canonicalOutcome)
      this.fact(`claim:${claim.fence}:released`, claim, {
        kind: 'resource',
        state: 'released',
        outcome: outcome.state
      })
      return { code: 'released' }
    })
  }

  facts(runId: string, after: number, limit: number) {
    return this.db
      .prepare(
        `SELECT sequence, fact_id, payload, digest FROM pipeline_resource_facts
         WHERE run_id = ? AND sequence > ? ORDER BY sequence LIMIT ?`
      )
      .all(runId, after, Math.min(Math.max(limit, 0), 100))
      .map((row) => ({
        sequence: Number(row.sequence),
        origin: 'resources' as const,
        factId: String(row.fact_id),
        runId,
        digest: String(row.digest),
        payload: PipelineResourceFactPayload.parse(JSON.parse(String(row.payload)))
      }))
  }

  fact(
    factId: string,
    subject: Pick<ResourceClaim, 'owner' | 'target'>,
    event: Pick<PipelineResourceFactPayload, 'kind' | 'state' | 'outcome'>
  ): void {
    const { owner, target } = subject
    const payload = JSON.stringify({
      ...event,
      hostId: target.hostId,
      namespace: target.namespace,
      invocationId: owner.invocationId,
      effectId: owner.effectId,
      attemptId: owner.attemptId
    } satisfies PipelineResourceFactPayload)
    const digest = createHash('sha256').update(payload).digest('hex')
    this.db
      .prepare(
        'INSERT INTO pipeline_resource_facts (fact_id, run_id, payload, digest) VALUES (?, ?, ?, ?)'
      )
      .run(factId, owner.runId, payload, digest)
  }

  private exactClaim(claim: ResourceClaim): ClaimRow | undefined {
    const row = this.readClaim(
      this.db
        .prepare('SELECT claim, state, outcome FROM pipeline_resource_claims WHERE fence = ?')
        .get(claim.fence)
    )
    return row && JSON.stringify(row.claim) === JSON.stringify(ResourceClaim.parse(claim))
      ? row
      : undefined
  }

  private readClaim(row: Record<string, unknown> | undefined): ClaimRow | undefined {
    if (!row) {
      return undefined
    }
    const { state, outcome } = row
    if (state !== 'held' && state !== 'unknown' && state !== 'released') {
      throw new Error('pipeline_resource_invalid_claim_state')
    }
    return {
      claim: ResourceClaim.parse(JSON.parse(String(row.claim))),
      state,
      outcome: typeof outcome === 'string' ? outcome : undefined
    }
  }

  private update(fence: number, state: 'unknown' | 'released', outcome: string): void {
    this.db
      .prepare('UPDATE pipeline_resource_claims SET state = ?, outcome = ? WHERE fence = ?')
      .run(state, outcome, fence)
  }
}
