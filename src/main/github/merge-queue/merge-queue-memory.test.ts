import { describe, expect, it } from 'vitest'
import type { HostedMergeQueueDeparture } from '#shared/source-control/merge-queue/hosted-merge-queue-types'
import {
  commitMergeQueueRead,
  dismissMergeQueueDepartures,
  getMergeQueueMemory,
  setMergeQueueMemory
} from './merge-queue-memory'

const departure = (prNumber: number): HostedMergeQueueDeparture => ({
  prNumber,
  title: `pr ${prNumber}`,
  url: `https://example.invalid/pull/${prNumber}`,
  kind: 'removed',
  reason: null,
  observedAt: 1
})

describe('merge queue memory', () => {
  it('keeps a dismissal made while a read was in flight', () => {
    setMergeQueueMemory('repo', {
      branch: 'main',
      entries: [],
      pending: [],
      departures: [departure(5)],
      last: null
    })
    const startedFrom = getMergeQueueMemory('repo')
    dismissMergeQueueDepartures('repo', [5])

    const committed = commitMergeQueueRead('repo', startedFrom, {
      branch: 'main',
      entries: [],
      pending: [],
      departures: [departure(5), departure(6)],
      last: null
    })

    expect(committed.departures.map((d) => d.prNumber)).toEqual([6])
    expect(getMergeQueueMemory('repo')?.departures.map((d) => d.prNumber)).toEqual([6])
  })
})
