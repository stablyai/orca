import { describe, expect, it } from 'vitest'
import { PendingReadingsOps } from './pending-readings-ops'

function drained(ops: PendingReadingsOps, log: string[]) {
  const { deletedAccounts, records } = ops.drain()
  for (const run of records) {
    run()
  }
  return { deletedAccounts, log }
}

describe('PendingReadingsOps', () => {
  it('applies deletes first and drops only records an account delete came after', () => {
    const ops = new PendingReadingsOps(2, 8)
    const log: string[] = []
    ops.addRecord('a', () => log.push('a-before-delete'))
    ops.addDelete('a')
    ops.addRecord('b', () => log.push('b-1'))
    ops.addRecord('a', () => log.push('a-after-delete'))
    ops.addRecord('b', () => log.push('b-2'))
    ops.addDelete('b')
    expect(drained(ops, log)).toEqual({ deletedAccounts: ['a', 'b'], log: ['a-after-delete'] })
  })

  it('keeps the newest records per account so a noisy account cannot evict another', () => {
    const ops = new PendingReadingsOps(2, 8)
    const log: string[] = []
    ops.addRecord('a', () => log.push('a-1'))
    for (let i = 1; i <= 5; i++) {
      ops.addRecord('b', () => log.push(`b-${i}`))
    }
    expect(drained(ops, log)).toEqual({ deletedAccounts: [], log: ['a-1', 'b-4', 'b-5'] })
  })

  it('drops the loaded history and earlier records once too many accounts are deleted', () => {
    const ops = new PendingReadingsOps(4, 1)
    const log: string[] = []
    ops.addDelete('a')
    ops.addRecord('c', () => log.push('c-before-overflow'))
    ops.addDelete('b')
    ops.addRecord('c', () => log.push('c-after-overflow'))
    expect(drained(ops, log)).toEqual({ deletedAccounts: null, log: ['c-after-overflow'] })
  })

  it('frees the recordCounts slot when an account is deleted so later live accounts are not dropped', () => {
    const ops = new PendingReadingsOps(2, 1)
    const log: string[] = []
    ops.addRecord('a', () => log.push('a-1'))
    ops.addDelete('a')
    ops.addRecord('b', () => log.push('b-1'))
    expect(drained(ops, log)).toEqual({ deletedAccounts: ['a'], log: ['b-1'] })
  })
})
