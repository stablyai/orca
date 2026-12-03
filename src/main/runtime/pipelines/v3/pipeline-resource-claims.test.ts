import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type {
  ResourceAttempt,
  ResourceClaim
} from '../../../../shared/pipelines/v3/pipeline-v3-resource-contracts'
import { targetSlotKey, TargetPin } from '../../../../shared/pipelines/v3/pipeline-v3-target'
import { openPipelineStoreFile } from '../pipeline-store-file'
import type { PipelineFixtureReports, FixtureReportTarget } from './pipeline-fixture-reports'
import { PipelineResourceComponent } from './pipeline-resource-component'

function attempt(name: string, runId = 'workflow'): ResourceAttempt {
  return {
    runId,
    visitId: `visit-${name}`,
    invocationId: `invoke-${name}`,
    effectId: name,
    attemptId: '1'
  }
}

function pin(key: string): FixtureReportTarget {
  return {
    hostId: 'local',
    namespace: 'fixture.report',
    slot: { workspaceInstanceId: 'workspace-1', key },
    expected: { kind: 'absent' }
  }
}

function acquire(
  reports: PipelineFixtureReports,
  owner: ResourceAttempt,
  target: FixtureReportTarget
) {
  const result = reports.acquire(owner, target)
  if (result.code !== 'acquired') {
    throw new Error(result.code)
  }
  return result.claim
}

function publish(reports: PipelineFixtureReports, claim: ResourceClaim, input: typeof write) {
  const result = reports.write(claim, input)
  if (result.code !== 'applied') {
    throw new Error(result.code)
  }
  return result
}

const write = { key: 'write-key', requestDigest: 'a'.repeat(64), text: 'ok' }

describe('workflow resource custody', () => {
  it('holds an unknown slot across connections and restart while a sibling finishes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-resource-claims-'))
    const path = join(dir, 'runs.sqlite')
    const connections: ReturnType<typeof openPipelineStoreFile>[] = []
    const connect = () => {
      const db = openPipelineStoreFile(path)
      connections.push(db)
      return new PipelineResourceComponent(db)
    }
    const close = () => {
      for (const db of connections.splice(0)) {
        db.close()
      }
    }
    try {
      const first = connect()
      const second = connect()
      const original = acquire(first.reports, attempt('one'), pin('r1'))
      const sibling = acquire(second.reports, attempt('sibling'), pin('r2'))
      expect(second.reports.acquire(attempt('blocked'), pin('r1'))).toEqual({
        code: 'resource_conflict'
      })
      expect(first.reports.acquire(original.owner, pin('r2'))).toEqual({
        code: 'resource_claim_stale'
      })
      const committed = publish(first.reports, original, write)
      expect(first.reports.release(original, { state: 'unknown' })).toEqual({
        code: 'effect_unknown'
      })
      const done = publish(second.reports, sibling, write)
      const siblingOutcome = {
        state: 'applied' as const,
        receiptId: done.receiptId,
        observed: done.observed
      }
      expect(second.reports.release(sibling, siblingOutcome)).toEqual({ code: 'released' })
      close()

      const reopened = connect()
      const { reports, journal } = reopened
      expect(reports.acquire(attempt('late'), pin('r1'))).toEqual({ code: 'resource_conflict' })
      expect(reports.verify(original)).toEqual({ code: 'effect_unknown' })
      expect(reports.release(original, { state: 'not_applied', receiptId: 'fake' })).toEqual({
        code: 'effect_unknown'
      })
      expect(reports.receipt(original, write)).toEqual(committed)
      expect(reports.write(original, write)).toEqual(committed)
      expect(reports.write(original, { ...write, text: 'changed' })).toEqual({
        code: 'idempotency_conflict'
      })
      expect(
        journal.facts('workflow', 0, 20).map((fact) => [fact.payload.effectId, fact.payload.state])
      ).toEqual([
        ['one', 'held'],
        ['sibling', 'held'],
        ['one', 'unknown'],
        ['sibling', 'released']
      ])
      expect(
        reports.release(original, {
          state: 'applied',
          receiptId: committed.receiptId,
          observed: committed.observed
        })
      ).toEqual({ code: 'released' })
      expect(reports.acquire(attempt('new-key'), pin('r1'))).toEqual({ code: 'target_changed' })
      expect(journal.verify({ ...original, owner: attempt('forged') })).toEqual({
        code: 'resource_claim_stale'
      })
    } finally {
      close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('deletes only the owned incarnation and replays a distinct cleanup receipt', () => {
    const db = openPipelineStoreFile(':memory:')
    try {
      const { reports, journal } = new PipelineResourceComponent(db)
      const target = pin('r1')
      const claim = acquire(reports, attempt('create'), target)
      const applied = publish(reports, claim, write)
      expect(
        reports.release(claim, {
          state: 'applied',
          receiptId: applied.receiptId,
          observed: applied.observed
        })
      ).toEqual({ code: 'released' })
      const existing = { ...target, expected: { kind: 'existing' as const, ...applied.observed } }

      expect(
        reports.cleanup(attempt('foreign-cleanup', 'unrelated-run'), existing, claim).state
      ).toBe('not_owned')
      expect(reports.observe(target)).toEqual(existing.expected)
      expect(reports.cleanupReceipt(attempt('cleanup'), existing, claim)).toBeUndefined()
      const clean = reports.cleanup(attempt('cleanup'), existing, claim)
      expect(clean.state).toBe('removed')
      expect(reports.cleanup(attempt('cleanup'), existing, claim)).toEqual(clean)
      expect(reports.cleanupReceipt(attempt('cleanup'), existing, claim)).toEqual(clean)
      expect(reports.observe(target)).toEqual({ kind: 'absent' })
      expect(reports.write(claim, { ...write, key: 'late-write' })).toEqual({
        code: 'resource_claim_stale'
      })

      const replacement = acquire(reports, attempt('replacement'), target)
      expect(replacement.fence).toBeGreaterThan(claim.fence)
      const newReport = publish(reports, replacement, { ...write, key: 'replacement' })
      expect(reports.cleanup(attempt('stale-cleanup'), existing, claim).state).toBe(
        'target_changed'
      )
      expect(reports.observe(target)).toEqual({ kind: 'existing', ...newReport.observed })
      expect(
        journal
          .facts('workflow', 0, 30)
          .filter((fact) => fact.payload.kind === 'cleanup')
          .map((fact) => [fact.payload.effectId, fact.payload.state])
      ).toEqual([
        ['cleanup', 'removed'],
        ['stale-cleanup', 'target_changed']
      ])
    } finally {
      db.close()
    }
  })

  it('uses host scope for shared installations and rejects profile-scoped aliases', () => {
    const extensionId = 'a'.repeat(32)
    const installed = TargetPin.parse({
      hostId: 'local',
      namespace: 'browser.extension.installation',
      slot: { extensionId },
      expected: { kind: 'existing', instanceId: 'installed-extension', incarnation: 'rev1' }
    })
    expect(targetSlotKey(installed)).toBe(
      `["local","browser.extension.installation",{"extensionId":"${extensionId}"}]`
    )
    expect(targetSlotKey({ ...installed, expected: { kind: 'absent' } })).toBe(
      targetSlotKey(installed)
    )
    expect(
      TargetPin.safeParse({ ...installed, slot: { extensionId, profileId: 'new' } }).success
    ).toBe(false)
  })
})
