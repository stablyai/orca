import { describe, expect, it } from 'vitest'
import type {
  HostedMergeQueueEntry,
  HostedMergeQueueSnapshot
} from '../../../shared/source-control/merge-queue/hosted-merge-queue-types'
import { applyDepartures, findDepartedMine, staleOrError } from './merge-queue-departures'

function entry(prNumber: number, mine: boolean): HostedMergeQueueEntry {
  return {
    prNumber,
    title: `PR ${prNumber}`,
    url: `u/${prNumber}`,
    author: null,
    position: prNumber,
    state: 'waiting',
    etaSeconds: null,
    enqueuedAt: '',
    mine,
    testCommitSha: null,
    checks: null
  }
}

describe('merge queue departures', () => {
  it('reports mine that left the queue, ignores others', () => {
    const prev = [entry(1, true), entry(2, false), entry(3, true)]
    const next = [entry(3, true)]
    expect(findDepartedMine(prev, next, []).map((e) => e.prNumber)).toEqual([1])
  })

  it('keeps an unclassified departure pending', () => {
    const gone = entry(1, true)
    const first = applyDepartures({
      departures: [],
      departed: [gone],
      classified: [{ prNumber: 1, kind: 'unknown' }],
      next: [],
      now: 10
    })
    expect(first.departures).toEqual([])
    expect(first.pending.map((e) => e.prNumber)).toEqual([1])

    const departed = findDepartedMine([], [], first.pending)
    const second = applyDepartures({
      departures: first.departures,
      departed,
      classified: [{ prNumber: 1, kind: 'removed', reason: 'CI failed' }],
      next: [],
      now: 20
    })
    expect(second.pending).toEqual([])
    expect(second.departures).toEqual([
      {
        prNumber: 1,
        title: 'PR 1',
        url: 'u/1',
        kind: 'removed',
        reason: 'CI failed',
        observedAt: 20
      }
    ])
  })

  it('drops a departure when the PR is back in the queue', () => {
    const result = applyDepartures({
      departures: [
        { prNumber: 1, title: 'PR 1', url: 'u/1', kind: 'removed', reason: null, observedAt: 1 }
      ],
      departed: [],
      classified: [],
      next: [entry(1, true)],
      now: 2
    })
    expect(result.departures).toEqual([])
  })

  it('does not duplicate a departure already recorded', () => {
    const existing = {
      prNumber: 1,
      title: 'PR 1',
      url: 'u/1',
      kind: 'removed' as const,
      reason: null,
      observedAt: 1
    }
    const result = applyDepartures({
      departures: [existing],
      departed: [entry(1, true)],
      classified: [{ prNumber: 1, kind: 'removed', reason: 'again' }],
      next: [],
      now: 2
    })
    expect(result.departures).toEqual([existing])
  })

  it('marks the last snapshot stale on failure', () => {
    const snapshot: HostedMergeQueueSnapshot = {
      branch: 'main',
      queueUrl: null,
      totalCount: 0,
      entries: [],
      departures: [],
      readAt: 1,
      stale: false
    }
    const result = staleOrError(snapshot)
    expect(result.status === 'ok' && result.snapshot.stale).toBe(true)
    expect(staleOrError(null)).toEqual({ status: 'error' })
  })
})
