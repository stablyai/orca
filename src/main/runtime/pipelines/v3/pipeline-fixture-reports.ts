import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { createHash, randomUUID } from 'node:crypto'
import * as z from 'zod'
import {
  ResourceAttempt,
  ResourceClaim,
  type ResourceEffectOutcome,
  type ResourceReleaseResult,
  type ResourceVerifyResult
} from '../../../../shared/pipelines/v3/pipeline-v3-resource-contracts'
import {
  PipelineResourceId,
  TargetIdentity,
  TargetPin,
  sameTargetExpectation,
  targetSlotKey,
  type TargetExpectation
} from '../../../../shared/pipelines/v3/pipeline-v3-target'
import type { JournalAcquireResult, PipelineResourceJournal } from './pipeline-resource-journal'

export type FixtureReportTarget = Extract<TargetPin, { namespace: 'fixture.report' }>

const HexDigest = lazyZodSchema(() => z.string().regex(/^[0-9a-f]{64}$/))
const ReportWrite = lazyZodSchema(() =>
  z.strictObject({
    key: PipelineResourceId,
    requestDigest: HexDigest,
    text: z.string().min(1).max(128)
  })
)
type ReportWrite = z.infer<typeof ReportWrite>

const ReportReceipt = lazyZodSchema(() =>
  z.strictObject({
    code: z.literal('applied'),
    receiptId: PipelineResourceId,
    observed: TargetIdentity,
    requestDigest: HexDigest,
    contentDigest: HexDigest
  })
)

const CleanupReceipt = lazyZodSchema(() =>
  z.strictObject({
    receiptId: PipelineResourceId,
    state: z.enum([
      'removed',
      'not_owned',
      'target_changed',
      'resource_conflict',
      'resource_claim_stale',
      'unknown'
    ])
  })
)

function fixtureTarget(target: TargetPin): FixtureReportTarget {
  const parsed = TargetPin.parse(target)
  if (parsed.namespace !== 'fixture.report') {
    throw new Error('pipeline_fixture_target_required')
  }
  return parsed
}

export class PipelineFixtureReports {
  constructor(private readonly journal: PipelineResourceJournal) {}

  observe(target: FixtureReportTarget): TargetExpectation {
    const row = this.report(targetSlotKey(target))
    return row
      ? { kind: 'existing', ...TargetIdentity.parse(JSON.parse(String(row.identity))) }
      : { kind: 'absent' }
  }

  acquire(owner: ResourceAttempt, target: FixtureReportTarget): JournalAcquireResult {
    return this.journal.write(() => {
      const prior = this.journal.preflight(owner, target)
      if (prior) {
        return prior
      }
      return sameTargetExpectation(target.expected, this.observe(target))
        ? this.journal.acquire(owner, target)
        : { code: 'target_changed' }
    })
  }

  verify(claim: ResourceClaim): ResourceVerifyResult {
    const current = this.journal.verify(claim)
    if (current.code !== 'verified') {
      return current
    }
    const target = fixtureTarget(claim.target)
    return sameTargetExpectation(target.expected, this.observe(target))
      ? current
      : { code: 'target_changed' }
  }

  write(claim: ResourceClaim, input: ReportWrite) {
    const target = fixtureTarget(claim.target)
    const write = ReportWrite.parse(input)
    const slot = targetSlotKey(target)
    const request = this.writeSubject(claim, write)
    return this.journal.write(() => {
      if (!this.journal.hasClaim(claim)) {
        return { code: 'resource_claim_stale' } as const
      }
      const db = this.journal.db
      const prior = this.findReceipt(slot, write.key, request)
      if (prior) {
        return prior
      }
      const verified = this.verify(claim)
      if (verified.code !== 'verified') {
        return verified
      }
      if (target.expected.kind !== 'absent') {
        return { code: 'target_changed' } as const
      }
      const observed = { instanceId: randomUUID(), incarnation: String(claim.fence) }
      db.prepare(
        'INSERT INTO pipeline_fixture_reports (slot_key, owner_fence, identity, content) VALUES (?, ?, ?, ?)'
      ).run(slot, claim.fence, JSON.stringify(observed), write.text)
      const report = this.report(slot)
      if (
        !report ||
        report.owner_fence !== claim.fence ||
        report.content !== write.text ||
        report.identity !== JSON.stringify(observed)
      ) {
        throw new Error('pipeline_fixture_readback_failed')
      }
      const receipt = ReportReceipt.parse({
        code: 'applied',
        receiptId: `fixture-write:${claim.fence}`,
        observed,
        requestDigest: write.requestDigest,
        contentDigest: createHash('sha256').update(write.text).digest('hex')
      })
      db.prepare(
        'INSERT INTO pipeline_fixture_report_effects (slot_key, effect_key, fence, request, result) VALUES (?, ?, ?, ?, ?)'
      ).run(slot, write.key, claim.fence, request, JSON.stringify(receipt))
      return receipt
    })
  }

  receipt(claim: ResourceClaim, input: ReportWrite) {
    const target = fixtureTarget(claim.target)
    const write = ReportWrite.parse(input)
    return this.journal.hasClaim(claim)
      ? this.findReceipt(targetSlotKey(target), write.key, this.writeSubject(claim, write))
      : ({ code: 'resource_claim_stale' } as const)
  }

  release(claim: ResourceClaim, outcome: ResourceEffectOutcome): ResourceReleaseResult {
    return this.journal.write(() => {
      const { target } = claim
      const effect = this.journal.db
        .prepare(
          'SELECT result FROM pipeline_fixture_report_effects WHERE slot_key = ? AND fence = ?'
        )
        .get(targetSlotKey(target), claim.fence)
      if (outcome.state === 'not_applied' && effect) {
        return this.journal.release(claim, { state: 'unknown' })
      }
      if (outcome.state === 'applied') {
        const proof = effect && ReportReceipt.parse(JSON.parse(String(effect.result)))
        if (
          !proof ||
          outcome.receiptId !== proof.receiptId ||
          outcome.observed?.instanceId !== proof.observed.instanceId ||
          outcome.observed.incarnation !== proof.observed.incarnation
        ) {
          return this.journal.release(claim, { state: 'unknown' })
        }
      }
      return this.journal.release(claim, outcome)
    })
  }

  cleanup(owner: ResourceAttempt, target: TargetPin, creation: ResourceClaim) {
    const canonical = fixtureTarget(target)
    const attempt = ResourceAttempt.parse(owner)
    const created = ResourceClaim.parse(creation)
    const attemptKey = JSON.stringify(attempt)
    const request = JSON.stringify({ target: canonical, created })
    return this.journal.write(() => {
      const db = this.journal.db
      const prior = this.findCleanupReceipt(attemptKey, request)
      if (prior) {
        return prior
      }
      const receiptId = `fixture-cleanup:${randomUUID()}`
      const result = CleanupReceipt.parse({
        receiptId,
        state: this.removeOwned(attempt, canonical, created, receiptId)
      })
      db.prepare(
        'INSERT INTO pipeline_fixture_report_cleanups (attempt_key, request, result) VALUES (?, ?, ?)'
      ).run(attemptKey, request, JSON.stringify(result))
      this.journal.fact(
        result.receiptId,
        { owner: attempt, target: canonical },
        {
          kind: 'cleanup',
          state: result.state
        }
      )
      return result
    })
  }

  cleanupReceipt(owner: ResourceAttempt, target: TargetPin, creation: ResourceClaim) {
    return this.findCleanupReceipt(
      JSON.stringify(ResourceAttempt.parse(owner)),
      JSON.stringify({ target: fixtureTarget(target), created: ResourceClaim.parse(creation) })
    )
  }

  private removeOwned(
    owner: ResourceAttempt,
    target: FixtureReportTarget,
    creation: ResourceClaim,
    receiptId: string
  ) {
    const slot = targetSlotKey(target)
    if (
      target.expected.kind !== 'existing' ||
      creation.target.expected.kind !== 'absent' ||
      creation.owner.runId !== owner.runId ||
      creation.owner.effectId === owner.effectId ||
      targetSlotKey(creation.target) !== slot ||
      !this.journal.hasClaim(creation)
    ) {
      return 'not_owned'
    }
    const report = this.report(slot)
    if (!report || !sameTargetExpectation(target.expected, this.observe(target))) {
      return 'target_changed'
    }
    if (report.owner_fence !== creation.fence) {
      return 'not_owned'
    }
    const acquired = this.acquire(owner, target)
    if (acquired.code !== 'acquired') {
      return acquired.code === 'effect_unknown' ? 'unknown' : acquired.code
    }
    const result = this.journal.db
      .prepare(
        'DELETE FROM pipeline_fixture_reports WHERE slot_key = ? AND owner_fence = ? AND identity = ?'
      )
      .run(slot, creation.fence, String(report.identity))
    if (result.changes !== 1 || this.observe(target).kind !== 'absent') {
      throw new Error('pipeline_fixture_cleanup_readback_failed')
    }
    const { instanceId, incarnation } = target.expected
    const released = this.journal.release(acquired.claim, {
      state: 'applied',
      receiptId,
      observed: { instanceId, incarnation }
    })
    if (released.code !== 'released') {
      throw new Error('pipeline_fixture_cleanup_claim_unresolved')
    }
    return 'removed'
  }

  private writeSubject(claim: ResourceClaim, write: ReportWrite): string {
    const { runId, visitId, invocationId, effectId } = ResourceClaim.parse(claim).owner
    return JSON.stringify({
      runId,
      visitId,
      invocationId,
      effectId,
      target: fixtureTarget(claim.target),
      write
    })
  }

  private findReceipt(slot: string, key: string, request: string) {
    const prior = this.journal.db
      .prepare(
        'SELECT request, result FROM pipeline_fixture_report_effects WHERE slot_key = ? AND effect_key = ?'
      )
      .get(slot, key)
    if (prior) {
      return prior.request === request
        ? ReportReceipt.parse(JSON.parse(String(prior.result)))
        : ({ code: 'idempotency_conflict' } as const)
    }
    return undefined
  }

  private findCleanupReceipt(attemptKey: string, request: string) {
    const prior = this.journal.db
      .prepare('SELECT request, result FROM pipeline_fixture_report_cleanups WHERE attempt_key = ?')
      .get(attemptKey)
    if (prior) {
      if (prior.request !== request) {
        throw new Error('pipeline_resource_cleanup_request_conflict')
      }
      return CleanupReceipt.parse(JSON.parse(String(prior.result)))
    }
    return undefined
  }

  private report(slot: string) {
    return this.journal.db
      .prepare(
        'SELECT owner_fence, identity, content FROM pipeline_fixture_reports WHERE slot_key = ?'
      )
      .get(slot)
  }
}
