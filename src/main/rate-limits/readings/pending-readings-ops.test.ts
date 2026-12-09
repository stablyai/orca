import { describe, expect, it } from 'vitest'
import { PendingReadingsOps } from './pending-readings-ops'

describe('PendingReadingsOps', () => {
  it('keeps the newest records and the latest delete per account, replayed in arrival order', () => {
    const ops = new PendingReadingsOps(2)
    const log: string[] = []
    ops.addRecord(() => log.push('record-1'))
    ops.addDelete('local|codex|a', () => log.push('delete-a-1'))
    ops.addRecord(() => log.push('record-2'))
    ops.addDelete('local|codex|b', () => log.push('delete-b'))
    ops.addRecord(() => log.push('record-3'))
    ops.addDelete('local|codex|a', () => log.push('delete-a-2'))
    for (const run of ops.drain()) {
      run()
    }
    expect(log).toEqual(['record-2', 'delete-b', 'record-3', 'delete-a-2'])
    expect(ops.drain()).toEqual([])
  })
})
