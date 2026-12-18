import { describe, expect, it } from 'vitest'
import { ProfileStateWriterReopenPolicy } from './profile-state-writer-reopen-policy'
import { ProfileStateDatabaseOpenError } from '../database/profile-state-database-errors'

describe('profile state writer reopen policy', () => {
  it('retries wal-shm-unsupported with backoff instead of treating it as terminal', () => {
    let now = 1_000
    const policy = new ProfileStateWriterReopenPolicy(() => now)
    const error = new ProfileStateDatabaseOpenError('wal-shm-unsupported', 'no shared memory')

    expect(policy.recordFailure(error, true)).toEqual({ retryInMs: 0 })
    policy.admit()
    now += 1
    expect(policy.recordFailure(error)).toEqual({ retryInMs: 1_000 })
    expect(() => policy.admit()).toThrow(error)
    now += 1_000
    expect(() => policy.admit()).not.toThrow()
  })

  it('keeps a revision conflict terminal', () => {
    const policy = new ProfileStateWriterReopenPolicy(() => 1_000)
    const error = Object.assign(new Error('moved on'), { code: 'profile-state-revision-conflict' })

    expect(policy.recordFailure(error)).toBeNull()
  })
})
