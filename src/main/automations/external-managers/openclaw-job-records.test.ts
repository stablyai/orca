import { describe, expect, it } from 'vitest'
import { mapOpenClawJobs } from './openclaw-job-records'

describe('mapOpenClawJobs', () => {
  it('sorts runs with valid timestamps ahead of undated runs regardless of input order', () => {
    const older = { id: 'run-c', runAt: '2026-01-01T00:00:00.000Z', status: 'completed' }
    const undated = { id: 'run-b', runAt: null, status: 'unknown' }
    const newer = { id: 'run-a', runAt: '2026-01-02T00:00:00.000Z', status: 'completed' }

    const expectedOrder = ['run-a', 'run-c', 'run-b']

    for (const runs of [
      [older, undated, newer],
      [newer, older, undated],
      [undated, older, newer],
      [newer, undated, older]
    ]) {
      const [job] = mapOpenClawJobs('mgr-1', [{ id: 'job-1', runs }])
      expect(job.runs.map((run) => run.id)).toEqual(expectedOrder)
    }
  })

  it('orders invalid runAt strings after dated runs and deterministically by id', () => {
    const [job] = mapOpenClawJobs('mgr-1', [
      {
        id: 'job-1',
        runs: [
          { id: 'run-z', runAt: 'not-a-date', status: 'unknown' },
          { id: 'run-a', runAt: '2026-01-01T00:00:00.000Z', status: 'completed' },
          { id: 'run-m', runAt: null, status: 'failed' }
        ]
      }
    ])

    expect(job.runs.map((run) => run.id)).toEqual(['run-a', 'run-z', 'run-m'])
  })

  it('breaks equal timestamp ties deterministically by id descending', () => {
    const ts = '2026-01-02T12:00:00.000Z'
    const first = { id: 'run-1', runAt: ts, status: 'completed' }
    const second = { id: 'run-2', runAt: ts, status: 'completed' }

    const [jobA] = mapOpenClawJobs('mgr-1', [{ id: 'job-1', runs: [first, second] }])
    const [jobB] = mapOpenClawJobs('mgr-1', [{ id: 'job-1', runs: [second, first] }])

    expect(jobA.runs.map((run) => run.id)).toEqual(['run-2', 'run-1'])
    expect(jobB.runs.map((run) => run.id)).toEqual(['run-2', 'run-1'])
  })
})
