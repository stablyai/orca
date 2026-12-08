// Verify that with ORCA_LAYOUT_OWNER_IS_MAIN off, runDurableMutation stays strictly one-at-a-time.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanupMultiPartitionStores,
  createMultiPartitionStore,
  PARTITIONS,
  WORKSPACES_BY_HOST
} from './durable-mutation-group-commit.test-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

afterEach(async () => {
  await cleanupMultiPartitionStores()
})

describe('durable mutation group commit switch-off gating', () => {
  it('commits every queued mutation one at a time when ORCA_LAYOUT_OWNER_IS_MAIN is false', async () => {
    const harness = await createMultiPartitionStore()
    const hostId = PARTITIONS[0]!
    const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!

    const gate0 = harness.authority.pause()
    const trigger = harness.store.runDurableMutation(() => ({ value: 't0', rollback: () => {} }), {
      batchable: true
    })
    await gate0.started.promise

    let settled = 0
    const p1 = harness.store
      .runDurableMutation(
        () => {
          const previous = harness.store.getSettings().theme
          harness.store.updateSettings({ theme: 'dark' })
          return {
            value: 'm1',
            rollback: () => harness.store.updateSettings({ theme: previous })
          }
        },
        { batchable: true }
      )
      .then((res) => {
        settled++
        return res
      })
    const p2 = harness.store
      .runDurableMutation(
        () => {
          const previous = harness.store.getSettings().theme
          harness.store.updateSettings({ theme: 'light' })
          return {
            value: 'm2',
            rollback: () => harness.store.updateSettings({ theme: previous })
          }
        },
        { batchable: true }
      )
      .then((res) => {
        settled++
        return res
      })

    // With switch off, m1 and m2 must NOT coalesce: m1 resolves before m2's write finishes.
    const gate1 = harness.authority.pause()
    gate0.finish.resolve()
    await trigger
    await gate1.started.promise

    const gate2 = harness.authority.pause()
    gate1.finish.resolve()
    await p1
    await gate2.started.promise
    expect(settled).toBe(1)

    gate2.finish.resolve()
    await expect(p2).resolves.toBe('m2')
    expect(settled).toBe(2)
    expect(harness.store.getSettings().theme).toBe('light')
    expect(workspace).toBeTruthy()
  })

  it('runs a close queued before a fatal freeze so it still reports PTYs to kill before failing at disk write', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createMultiPartitionStore()
      const gate = harness.authority.pause()
      const trigger = harness.store.runDurableMutation(() => ({ value: 't0' }))
      await gate.started.promise

      const pFatal = harness.store.runDurableMutation(() => {
        throw new Error('fatal_before_close')
      })
      const ptysToKill: string[] = []
      const pQueuedClose = harness.store.runDurableMutation(() => {
        // Matches closeTerminalSurface queued before a fatal throw: mutate runs and reports PTYs before writeToDiskAsync fails.
        ptysToKill.push('pty-queued-close')
        return { value: undefined }
      })

      gate.finish.resolve()
      await trigger
      const [fatalRes, closeRes] = await Promise.allSettled([pFatal, pQueuedClose])
      expect(fatalRes.status).toBe('rejected')
      expect(closeRes.status).toBe('rejected')
      if (closeRes.status === 'rejected') {
        expect(String(closeRes.reason)).toContain('fatal_before_close')
      }
      expect(ptysToKill).toEqual(['pty-queued-close'])
    } finally {
      errSpy.mockRestore()
    }
  })
})
