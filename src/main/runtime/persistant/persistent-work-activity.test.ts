import { afterEach, describe, expect, it } from 'vitest'
import {
  acquirePersistentWorkLease,
  persistentWorkBusy,
  persistentWorkLeaseCount,
  resetPersistentWorkActivityForTests
} from './persistent-work-activity'

describe('persistent work lifecycle activity', () => {
  afterEach(() => resetPersistentWorkActivityForTests())
  it('keeps runtime busy while any durable work holds a lease', () => {
    const releaseA = acquirePersistentWorkLease('work-a')
    const releaseB = acquirePersistentWorkLease('work-b')
    expect(persistentWorkBusy()).toBe(true)
    expect(persistentWorkLeaseCount()).toBe(2)
    releaseA()
    expect(persistentWorkBusy()).toBe(true)
    releaseB()
    expect(persistentWorkBusy()).toBe(false)
  })
  it('releasing a lease is idempotent and empty ids are refused', () => {
    const release = acquirePersistentWorkLease('work-a')
    release()
    release()
    expect(persistentWorkLeaseCount()).toBe(0)
    expect(() => acquirePersistentWorkLease('')).toThrow()
  })
})
