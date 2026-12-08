// Adversarial ordering, boundary, quit-flush, dirty-domain, and re-entrancy tests for durable mutation group commit.

import { describe, expect, it, vi } from 'vitest'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { isClosedPaneFenced } from '../../terminal-topology/pane-ownership/closed-pane-binding-fence'
import { MAX_DURABLE_MUTATION_BATCH_SIZE } from './primary-state-writes'
import {
  createAdversarialHarness,
  deterministicUuid,
  LOCAL_HOST,
  LOCAL_WS,
  snapshotAll
} from './durable-mutation-group-commit-adversarial.test-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

describe('durable mutation group commit — adversarial ordering & boundaries', () => {
  it('keeps batch 1 replies and frameSeq isolated when batch 2 fails while batch 1 is replying', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createAdversarialHarness()
      const gate0 = harness.pauseWrite()
      const trigger = harness.store.applyLayoutCommand(
        {
          type: 'renameTab',
          workspace: LOCAL_WS,
          tabId: harness.seedTabs.localTab1.tabId,
          kind: 'custom',
          title: 'trigger'
        },
        [LOCAL_HOST]
      )
      await gate0.started.promise

      const batch1Promises: Promise<unknown>[] = []
      for (let i = 0; i < MAX_DURABLE_MUTATION_BATCH_SIZE - 1; i++) {
        batch1Promises.push(
          harness.store.applyLayoutCommand(
            {
              type: 'renameTab',
              workspace: LOCAL_WS,
              tabId: harness.seedTabs.localTab1.tabId,
              kind: 'custom',
              title: `b1-${i}`
            },
            [LOCAL_HOST]
          )
        )
      }
      // Async wrapper + onEffects mirrors real layout.apply RPC replyAfterCommit microtask hops.
      const batch1LastReply = harness.frames.stream.replyAfterCommit(async () => {
        return await harness.store.applyLayoutCommand(
          {
            type: 'renameTab',
            workspace: LOCAL_WS,
            tabId: harness.seedTabs.localTab1.tabId,
            kind: 'custom',
            title: 'b1-final'
          },
          [LOCAL_HOST],
          { onEffects: () => {} }
        )
      })
      const batch2Cmd = harness.store.applyLayoutCommand(
        {
          type: 'renameTab',
          workspace: LOCAL_WS,
          tabId: harness.seedTabs.localTab1.tabId,
          kind: 'custom',
          title: 'b2-will-fail'
        },
        [LOCAL_HOST]
      )

      const gate1 = harness.pauseWrite()
      gate0.finish.resolve()
      await trigger
      await gate1.started.promise

      gate1.finish.resolve()
      void Promise.resolve().then(() => {
        harness.authority.failNextWrite()
      })

      const [, lastReply, batch2Settled] = await Promise.all([
        Promise.all(batch1Promises),
        batch1LastReply,
        batch2Cmd.then(
          (value) => ({ status: 'fulfilled' as const, value }),
          (reason) => ({ status: 'rejected' as const, reason })
        )
      ])

      expect(lastReply.ok).toBe(true)
      expect(batch2Settled.status).toBe('rejected')

      const frameAtReply = harness.frames.layoutAtSeq(lastReply.frameSeq, LOCAL_WS)
      const tabAtReply = frameAtReply?.tabs.find((t) => t.id === harness.seedTabs.localTab1.tabId)
      expect(tabAtReply?.customTitle).toBe('b1-final')

      const memTab = harness.store
        .getWorkspaceSession(LOCAL_HOST)
        .tabsByWorktree[LOCAL_WS]?.find((t) => t.id === harness.seedTabs.localTab1.tabId)
      const diskTab = harness
        .readDiskState()
        .workspaceSession.tabsByWorktree[LOCAL_WS]?.find(
          (t) => t.id === harness.seedTabs.localTab1.tabId
        )
      const latestFrameTab = harness.frames.layouts
        .get(LOCAL_WS)
        ?.tabs.find((t) => t.id === harness.seedTabs.localTab1.tabId)
      expect(memTab?.customTitle).toBe('b1-final')
      expect(diskTab?.customTitle).toBe('b1-final')
      expect(latestFrameTab?.customTitle).toBe('b1-final')
    } finally {
      errSpy.mockRestore()
    }
  })

  it('handles close plus reopen of the same tab in one batch with a failed write consistently with one-at-a-time execution', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const seq = await createAdversarialHarness()
      const batched = await createAdversarialHarness()
      const tab = seq.seedTabs.localTab2
      const closeCmd: LayoutCommand = {
        type: 'closeTabs',
        workspace: LOCAL_WS,
        tabIds: [tab.tabId],
        force: true
      }
      const reopenCmd: LayoutCommand = {
        type: 'createTerminalTab',
        workspace: LOCAL_WS,
        tabId: tab.tabId,
        leafId: tab.leafId
      }

      seq.authority.setFailAllWrites(true)
      batched.authority.setFailAllWrites(true)

      const seqClose = await seq.store.applyLayoutCommand(closeCmd, [LOCAL_HOST])
      const seqReopen = await seq.store.applyLayoutCommand(reopenCmd, [LOCAL_HOST]).then(
        (value) => ({ status: 'fulfilled' as const, value }),
        (reason) => ({ status: 'rejected' as const, reason })
      )

      const [batchedClose, batchedReopen] = await Promise.allSettled([
        batched.store.applyLayoutCommand(closeCmd, [LOCAL_HOST]),
        batched.store.applyLayoutCommand(reopenCmd, [LOCAL_HOST])
      ])

      expect(seqClose).toMatchObject({ ok: true })
      expect(seqReopen.status).toBe('rejected')
      expect(batchedClose.status).toBe('fulfilled')
      expect(batchedReopen.status).toBe('rejected')
      expect(isClosedPaneFenced(`${tab.tabId}:${tab.leafId}`)).toBe(true)

      seq.authority.setFailAllWrites(false)
      batched.authority.setFailAllWrites(false)
      await seq.store.flushPendingOrThrowAsync()
      await batched.store.flushPendingOrThrowAsync()

      expect(snapshotAll(batched)).toEqual(snapshotAll(seq))
      expect(
        batched
          .readDiskState()
          .workspaceSession.tabsByWorktree[LOCAL_WS]?.some((t) => t.id === tab.tabId)
      ).toBe(false)
    } finally {
      errSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('drains in-flight and already-queued batches before quit flush closes the authority, and rejects post-quit mutations', async () => {
    const harness = await createAdversarialHarness()
    const gate1 = harness.pauseWrite()
    let b1Settled = false
    let b2Settled = false
    const p1 = harness.store
      .applyLayoutCommand(
        {
          type: 'renameTab',
          workspace: LOCAL_WS,
          tabId: harness.seedTabs.localTab1.tabId,
          kind: 'custom',
          title: 'in-flight-before-quit'
        },
        [LOCAL_HOST]
      )
      .then((res) => {
        b1Settled = true
        return res
      })
    await gate1.started.promise

    const p2 = harness.store
      .applyLayoutCommand(
        {
          type: 'createTerminalTab',
          workspace: LOCAL_WS,
          tabId: 'queued-before-quit',
          leafId: deterministicUuid(701)
        },
        [LOCAL_HOST]
      )
      .then((res) => {
        b2Settled = true
        return res
      })

    const quitFlush = harness.store.flushFinalOrThrowAsync()
    const postQuit = harness.store.applyLayoutCommand(
      {
        type: 'renameTab',
        workspace: LOCAL_WS,
        tabId: harness.seedTabs.localTab1.tabId,
        kind: 'custom',
        title: 'after-quit'
      },
      [LOCAL_HOST]
    )

    await expect(postQuit).rejects.toThrow('Cannot mutate finalized profile persistence')
    expect(b1Settled).toBe(false)
    expect(b2Settled).toBe(false)
    expect(harness.authority.close).not.toHaveBeenCalled()

    gate1.finish.resolve()
    const [r1, r2] = await Promise.all([p1, p2])
    await quitFlush

    expect(r1).toMatchObject({ ok: true })
    expect(r2).toMatchObject({ ok: true })
    expect(harness.authority.close).toHaveBeenCalledTimes(1)

    const disk = harness.readDiskState()
    const tabs = disk.workspaceSession.tabsByWorktree[LOCAL_WS] ?? []
    expect(tabs.find((t) => t.id === harness.seedTabs.localTab1.tabId)?.customTitle).toBe(
      'in-flight-before-quit'
    )
    expect(tabs.some((t) => t.id === 'queued-before-quit')).toBe(true)
  })

  it('commits exactly MAX_DURABLE_MUTATION_BATCH_SIZE queued commands in 1 write and splits MAX+1 into 2 writes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_700_000_000_000)
    try {
      const harness = await createAdversarialHarness()
      const { tabId } = harness.seedTabs.localTab1

      const gate0 = harness.pauseWrite()
      const trigger0 = harness.store.applyLayoutCommand(
        { type: 'renameTab', workspace: LOCAL_WS, tabId, kind: 'custom', title: 't0' },
        [LOCAL_HOST]
      )
      await gate0.started.promise

      const exact256: Promise<unknown>[] = []
      let settled256 = 0
      for (let i = 0; i < MAX_DURABLE_MUTATION_BATCH_SIZE; i++) {
        exact256.push(
          harness.store
            .applyLayoutCommand(
              {
                type: 'renameTab',
                workspace: LOCAL_WS,
                tabId,
                kind: 'custom',
                title: `exact-${i}`
              },
              [LOCAL_HOST]
            )
            .then((res) => {
              settled256++
              return res
            })
        )
      }

      const capturesBefore256 = harness.authority.captures.length
      const gate256 = harness.pauseWrite()
      gate0.finish.resolve()
      await trigger0
      await gate256.started.promise

      await Promise.resolve()
      expect(settled256).toBe(0)

      gate256.finish.resolve()
      await Promise.all(exact256)
      expect(harness.authority.captures.length - capturesBefore256).toBe(1)
      expect(
        harness
          .readDiskState()
          .workspaceSession.tabsByWorktree[LOCAL_WS]?.find((t) => t.id === tabId)?.customTitle
      ).toBe(`exact-${MAX_DURABLE_MUTATION_BATCH_SIZE - 1}`)

      const gateT = harness.pauseWrite()
      const trigger1 = harness.store.applyLayoutCommand(
        { type: 'renameTab', workspace: LOCAL_WS, tabId, kind: 'custom', title: 't1' },
        [LOCAL_HOST]
      )
      await gateT.started.promise

      const burst257: Promise<unknown>[] = []
      let batch2Resolved = false
      for (let i = 0; i < MAX_DURABLE_MUTATION_BATCH_SIZE + 1; i++) {
        const p = harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace: LOCAL_WS, tabId, kind: 'custom', title: `spill-${i}` },
          [LOCAL_HOST]
        )
        if (i === MAX_DURABLE_MUTATION_BATCH_SIZE) {
          burst257.push(
            p.then((res) => {
              batch2Resolved = true
              return res
            })
          )
        } else {
          burst257.push(p)
        }
      }

      const capturesBefore257 = harness.authority.captures.length
      const gateB1 = harness.pauseWrite()
      gateT.finish.resolve()
      await trigger1
      await gateB1.started.promise

      const gateB2 = harness.pauseWrite()
      gateB1.finish.resolve()
      await gateB2.started.promise

      await Promise.all(burst257.slice(0, MAX_DURABLE_MUTATION_BATCH_SIZE))
      expect(batch2Resolved).toBe(false)
      expect(
        harness
          .readDiskState()
          .workspaceSession.tabsByWorktree[LOCAL_WS]?.find((t) => t.id === tabId)?.customTitle
      ).toBe(`spill-${MAX_DURABLE_MUTATION_BATCH_SIZE - 1}`)

      gateB2.finish.resolve()
      await burst257[MAX_DURABLE_MUTATION_BATCH_SIZE]
      expect(batch2Resolved).toBe(true)
      expect(harness.authority.captures.length - capturesBefore257).toBe(2)
      expect(
        harness
          .readDiskState()
          .workspaceSession.tabsByWorktree[LOCAL_WS]?.find((t) => t.id === tabId)?.customTitle
      ).toBe(`spill-${MAX_DURABLE_MUTATION_BATCH_SIZE}`)
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves dirty non-layout profile domains across a failed layout batch and concurrent in-flight writes', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createAdversarialHarness()
      const { tabId } = harness.seedTabs.localTab1

      harness.store.updateSettings({ theme: 'dark' })
      harness.store.updateOnboarding({ outcome: 'dismissed' })

      harness.authority.failNextWrite()
      const failedBatch = await Promise.allSettled([
        harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace: LOCAL_WS, tabId, kind: 'custom', title: 'rolled-back' },
          [LOCAL_HOST]
        ),
        harness.store.applyLayoutCommand(
          {
            type: 'createTerminalTab',
            workspace: LOCAL_WS,
            tabId: 'rolled-back-tab',
            leafId: deterministicUuid(801)
          },
          [LOCAL_HOST]
        )
      ])
      expect(failedBatch.every((r) => r.status === 'rejected')).toBe(true)

      expect(harness.store.getSettings().theme).toBe('dark')
      expect(harness.store.getOnboarding().outcome).toBe('dismissed')

      await harness.store.flushPendingOrThrowAsync()
      const diskAfterRecovery = harness.readDiskState()
      expect(diskAfterRecovery.settings.theme).toBe('dark')
      expect(diskAfterRecovery.onboarding?.outcome).toBe('dismissed')
      const savedTabs = diskAfterRecovery.workspaceSession.tabsByWorktree[LOCAL_WS] ?? []
      expect(savedTabs.find((t) => t.id === tabId)?.customTitle).toBeNull()
      expect(savedTabs.some((t) => t.id === 'rolled-back-tab')).toBe(false)

      const gate = harness.pauseWrite()
      const inFlight = harness.store.applyLayoutCommand(
        { type: 'renameTab', workspace: LOCAL_WS, tabId, kind: 'custom', title: 'committed' },
        [LOCAL_HOST]
      )
      await gate.started.promise
      harness.store.updateSettings({ theme: 'light' })
      gate.finish.resolve()
      await inFlight

      await harness.store.flushPendingOrThrowAsync()
      const finalDisk = harness.readDiskState()
      expect(finalDisk.settings.theme).toBe('light')
      expect(
        finalDisk.workspaceSession.tabsByWorktree[LOCAL_WS]?.find((t) => t.id === tabId)
          ?.customTitle
      ).toBe('committed')
    } finally {
      errSpy.mockRestore()
    }
  })

  it('orders re-entrant commands from reply callbacks and operation listeners after already-queued work and never replies before disk', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createAdversarialHarness()
      const { tabId } = harness.seedTabs.localTab1
      const order: string[] = []

      const gate0 = harness.pauseWrite()
      const trigger = harness.store.applyLayoutCommand(
        { type: 'renameTab', workspace: LOCAL_WS, tabId, kind: 'custom', title: 't0' },
        [LOCAL_HOST]
      )
      await gate0.started.promise

      let reentrantPromise!: Promise<unknown>
      let reentrantSettled = false
      const batch1: Promise<unknown>[] = []
      for (let i = 0; i < MAX_DURABLE_MUTATION_BATCH_SIZE; i++) {
        const p = harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace: LOCAL_WS, tabId, kind: 'custom', title: `b1-${i}` },
          [LOCAL_HOST]
        )
        if (i === 0) {
          batch1.push(
            p.then((res) => {
              order.push('b1-reply')
              reentrantPromise = harness.store
                .applyLayoutCommand(
                  {
                    type: 'renameTab',
                    workspace: LOCAL_WS,
                    tabId,
                    kind: 'custom',
                    title: 'reentrant-from-reply'
                  },
                  [LOCAL_HOST]
                )
                .then((inner) => {
                  reentrantSettled = true
                  order.push('reentrant-reply')
                  return inner
                })
              return res
            })
          )
        } else {
          batch1.push(p)
        }
      }
      const batch2 = harness.store
        .applyLayoutCommand(
          { type: 'renameTab', workspace: LOCAL_WS, tabId, kind: 'custom', title: 'b2-first' },
          [LOCAL_HOST]
        )
        .then((res) => {
          order.push('b2-reply')
          return res
        })

      const gate1 = harness.pauseWrite()
      gate0.finish.resolve()
      await trigger
      await gate1.started.promise

      const gate2 = harness.pauseWrite()
      gate1.finish.resolve()
      await Promise.all(batch1)
      await gate2.started.promise

      expect(reentrantPromise).toBeDefined()
      expect(reentrantSettled).toBe(false)

      gate2.finish.resolve()
      await Promise.all([batch2, reentrantPromise])

      expect(order).toEqual(['b1-reply', 'b2-reply', 'reentrant-reply'])
      expect(
        harness
          .readDiskState()
          .workspaceSession.tabsByWorktree[LOCAL_WS]?.find((t) => t.id === tabId)?.customTitle
      ).toBe('reentrant-from-reply')

      let listenerIssued: Promise<unknown> | null = null
      let listenerSettled = false
      const unsub = harness.store.onWorkspaceSessionOperationEnded(() => {
        if (listenerIssued) {
          return
        }
        listenerIssued = harness.store
          .applyLayoutCommand(
            {
              type: 'renameTab',
              workspace: LOCAL_WS,
              tabId,
              kind: 'custom',
              title: 'reentrant-from-listener'
            },
            [LOCAL_HOST]
          )
          .then((res) => {
            listenerSettled = true
            return res
          })
      })
      try {
        const gateOuter = harness.pauseWrite()
        const outer = harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace: LOCAL_WS, tabId, kind: 'custom', title: 'outer' },
          [LOCAL_HOST]
        )
        await gateOuter.started.promise
        expect(listenerIssued).not.toBeNull()
        expect(listenerSettled).toBe(false)

        const gateInner = harness.pauseWrite()
        gateOuter.finish.resolve()
        await outer
        await gateInner.started.promise
        expect(listenerSettled).toBe(false)

        gateInner.finish.resolve()
        await listenerIssued
        expect(listenerSettled).toBe(true)
        expect(
          harness
            .readDiskState()
            .workspaceSession.tabsByWorktree[LOCAL_WS]?.find((t) => t.id === tabId)?.customTitle
        ).toBe('reentrant-from-listener')
      } finally {
        unsub()
      }
    } finally {
      errSpy.mockRestore()
    }
  })
})
