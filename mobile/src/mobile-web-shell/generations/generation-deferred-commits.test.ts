import { describe, expect, it } from 'vitest'
import {
  createDeferredCommits,
  StageCleanupAfterActivationError
} from './generation-deferred-commits'
import type { StagedGeneration } from './generation-store'

const HOST = 'h'.repeat(8)
const MANIFEST: StagedGeneration['manifest'] = {
  schemaVersion: 1,
  buildId: 'b'.repeat(64),
  minCompatibleRuntimeProtocolVersion: 0,
  runtimeProtocolVersion: 1,
  entrypoint: 'index.html',
  totalBytes: 1,
  assets: [{ path: 'index.html', sha256: 'c'.repeat(64), byteLength: 1, contentType: 'text/html' }]
}

function stage(buildId: string): StagedGeneration {
  return { hostKey: HOST, buildId, directory: `file:///tmp/${buildId}`, manifest: MANIFEST }
}

describe('three-way claim', () => {
  it('T-F2a: claimed, then already-staged once it waits, then refused after its commit failed', async () => {
    const deferred = createDeferredCommits()
    const first = await deferred.claim(HOST, 'B')
    expect(first.kind).toBe('claimed')
    deferred.defer(stage('B'))
    if (first.kind === 'claimed') {
      first.release()
    }
    expect(await deferred.claim(HOST, 'B')).toEqual({ kind: 'already-staged' })
    const outcome = await deferred.commitUnread(
      HOST,
      async () => {
        throw new Error('commit failed')
      },
      async () => true
    )
    expect(outcome).toEqual({ failed: 'B' })
    expect(await deferred.claim(HOST, 'B')).toEqual({ kind: 'refused' })
    // A different build forgets the refusal.
    expect((await deferred.claim(HOST, 'C')).kind).toBe('claimed')
    expect((await deferred.claim(HOST, 'B')).kind).toBe('claimed')
  })

  it('T-D25d: a waiting claim reads both maps again after the first page settles', async () => {
    const staged = createDeferredCommits()
    const first = await staged.claim(HOST, 'B')
    const waiting = staged.claim(HOST, 'B')
    staged.defer(stage('B'))
    if (first.kind === 'claimed') {
      first.release()
    }
    expect(await waiting).toEqual({ kind: 'already-staged' })

    const refused = createDeferredCommits()
    const owner = await refused.claim(HOST, 'B')
    const queued = refused.claim(HOST, 'B')
    refused.defer(stage('B'))
    await refused.commitUnread(
      HOST,
      async () => {
        throw new Error('commit failed')
      },
      async () => true
    )
    if (owner.kind === 'claimed') {
      owner.release()
    }
    expect(await queued).toEqual({ kind: 'refused' })
  })
})

describe('commit attempt results', () => {
  it('returns null with readers or without a stage, committed on success, and one discard either way', async () => {
    const deferred = createDeferredCommits()
    expect(
      await deferred.commitUnread(
        HOST,
        async () => {},
        async () => true
      )
    ).toBeNull()
    deferred.defer(stage('B'))
    const hold = deferred.hold(HOST, { swap: () => {}, askAgain: () => 0, latestRound: () => 0 })
    expect(
      await deferred.commitUnread(
        HOST,
        async () => {},
        async () => true
      )
    ).toBeNull()
    hold.release()
    expect(
      await deferred.commitUnread(
        HOST,
        async () => {},
        async () => true
      )
    ).toEqual({
      committed: 'B'
    })
  })

  it('a cleanup failure after activation counts as committed, with one discard and no refusal', async () => {
    const deferred = createDeferredCommits()
    deferred.defer(stage('A'))
    let discards = 0
    const outcome = await deferred.commitUnread(
      HOST,
      async () => {
        throw new StageCleanupAfterActivationError({
          buildId: 'A',
          directory: 'file:///gen/A',
          manifest: MANIFEST
        })
      },
      async () => {
        discards += 1
        return false
      }
    )
    expect(outcome).toEqual({ committed: 'A' })
    expect(discards).toBe(1)
    expect((await deferred.claim(HOST, 'A')).kind).toBe('claimed')
  })
})

describe('incidents', () => {
  it('T-D44d / T-D44e: one per host; a stale ack keeps the newer one; stage drops never retire', () => {
    const deferred = createDeferredCommits()
    const older = deferred.noteIncident(HOST, 'B')
    const newer = deferred.noteIncident(HOST, 'C')
    expect(newer.id).toBeGreaterThan(older.id)
    expect(deferred.incident(HOST)).toEqual(newer)
    deferred.ackIncident(HOST, older.id)
    deferred.defer(stage('D'))
    deferred.drop(HOST)
    expect(deferred.incident(HOST)).toEqual(newer)
    deferred.ackIncident(HOST, newer.id)
    expect(deferred.incident(HOST)).toBeNull()
  })
})
