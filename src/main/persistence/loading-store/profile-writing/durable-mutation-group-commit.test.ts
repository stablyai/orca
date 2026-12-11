// Differential and invariant tests for bounded group commit on PrimaryStateWriteOperations.runDurableMutation:
// 1) 30-seed randomized differential test against sequential one-at-a-time execution across 4 partitions,
//    mixed layout + binding + runtime-close + clone-rollback + unflagged-no-rollback ops, and injected failures.
// 2) Atomicity (layout + terminal bindings in one worker transaction), reply-means-saved, reverse-order rollback +
//    republication, stay-closed-and-retry isolation for closes, and bounded batch flushing.
// 3) Quit flush drains in-flight and queued batches before closing, and rejects later mutations.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { MAX_DURABLE_MUTATION_BATCH_SIZE } from './primary-state-writes'
import {
  cleanupMultiPartitionStores,
  createMultiPartitionStore,
  deterministicUuid,
  executeOp,
  mulberry32,
  normalizeDynamicFields,
  PARTITIONS,
  releaseOpenStores,
  snapshotStore,
  WORKSPACES_BY_HOST,
  type Op
} from './durable-mutation-group-commit.test-fixture'
import {
  createAdversarialHarness,
  LOCAL_HOST,
  LOCAL_WS
} from './durable-mutation-group-commit-adversarial.test-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

afterEach(async () => {
  vi.useRealTimers()
  await cleanupMultiPartitionStores()
})

function generateRoundOps(
  rng: () => number,
  nextId: () => number,
  knownTabs: {
    hostId: ExecutionHostId
    workspace: string
    tabId: string
    leafId?: string
    ptyId?: string
  }[],
  count: number
): Op[] {
  const ops: Op[] = []
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)]!
  for (let i = 0; i < count; i++) {
    const roll = rng()
    const hostId = pick(PARTITIONS)
    const workspace = pick(WORKSPACES_BY_HOST.get(hostId)!)
    const id = nextId()
    if (roll < 0.16) {
      const tabId = `tab-${id}`
      const leafId = deterministicUuid(id)
      knownTabs.push({ hostId, workspace, tabId, leafId })
      ops.push({
        kind: 'layout',
        hostId,
        command: { type: 'createTerminalTab', workspace, tabId, leafId }
      })
      if (rng() < 0.5) {
        const ptyId = `pty-${id}`
        knownTabs.at(-1)!.ptyId = ptyId
        ops.push({ kind: 'bindPty', hostId, worktreeId: workspace, tabId, leafId, ptyId })
      }
    } else if (roll < 0.28) {
      const target = knownTabs.length > 0 ? pick(knownTabs) : undefined
      const tabId = target && rng() < 0.8 ? target.tabId : `missing-tab-${id}`
      const targetHost = target && rng() < 0.8 ? target.hostId : hostId
      const targetWs = target && rng() < 0.8 ? target.workspace : workspace
      ops.push({
        kind: 'layout',
        hostId: targetHost,
        command: {
          type: 'renameTab',
          workspace: targetWs,
          tabId,
          kind: 'custom',
          title: `title-${id}`
        }
      })
    } else if (roll < 0.38 && knownTabs.some((t) => t.leafId)) {
      const target = pick(knownTabs.filter((t) => t.leafId))
      const newLeafId = deterministicUuid(id)
      knownTabs.push({
        hostId: target.hostId,
        workspace: target.workspace,
        tabId: target.tabId,
        leafId: newLeafId
      })
      ops.push({
        kind: 'layout',
        hostId: target.hostId,
        command: {
          type: 'splitPane',
          workspace: target.workspace,
          tabId: target.tabId,
          leafId: target.leafId!,
          direction: rng() < 0.5 ? 'vertical' : 'horizontal',
          newLeafId
        }
      })
    } else if (roll < 0.48 && knownTabs.some((t) => t.leafId)) {
      const target = pick(knownTabs.filter((t) => t.leafId))
      ops.push({
        kind: 'layout',
        hostId: target.hostId,
        command: {
          type: 'renamePane',
          workspace: target.workspace,
          tabId: target.tabId,
          leafId: target.leafId!,
          title: `pane-${id}`
        }
      })
    } else if (roll < 0.57 && knownTabs.length > 0) {
      const target = pick(knownTabs)
      ops.push({
        kind: 'layout',
        hostId: target.hostId,
        command: {
          type: 'setTabProps',
          workspace: target.workspace,
          tabId: target.tabId,
          isPinned: rng() < 0.4
        }
      })
    } else if (roll < 0.65) {
      const tabId = `ed-${id}`
      const fileId = `/tmp/file-${id}.ts`
      knownTabs.push({ hostId, workspace, tabId })
      ops.push({
        kind: 'layout',
        hostId,
        command: {
          type: 'openEditorTab',
          workspace,
          tabId,
          fileId,
          contentType: 'editor',
          file: { filePath: fileId, relativePath: `file-${id}.ts`, language: 'typescript' }
        }
      })
    } else if (roll < 0.72) {
      const tabId = `chat-${id}`
      knownTabs.push({ hostId, workspace, tabId })
      ops.push({
        kind: 'layout',
        hostId,
        command: {
          type: 'openAgentSessionTab',
          workspace,
          tabId,
          sessionId: `session-${id}`,
          agent: 'claude'
        }
      })
    } else if (roll < 0.78) {
      ops.push({
        kind: 'layout',
        hostId,
        command: {
          type: 'createEmptyGroup',
          workspace,
          groupId: `empty-group-${id}`,
          split: { besideGroupId: `group-beside-${id}`, direction: 'right' }
        }
      })
    } else if (roll < 0.84 && knownTabs.length > 0) {
      const target = pick(knownTabs)
      if (target.leafId && rng() < 0.5) {
        ops.push({
          kind: 'layout',
          hostId: target.hostId,
          command: {
            type: 'closePane',
            workspace: target.workspace,
            tabId: target.tabId,
            leafId: target.leafId
          }
        })
      } else {
        ops.push({
          kind: 'layout',
          hostId: target.hostId,
          command: {
            type: 'closeTabs',
            workspace: target.workspace,
            tabIds: [target.tabId],
            force: rng() < 0.7
          }
        })
      }
    } else if (roll < 0.88 && knownTabs.length > 0) {
      const target = pick(knownTabs)
      ops.push({
        kind: 'runtimeClose',
        hostId: target.hostId,
        worktreeId: target.workspace,
        tabId: target.tabId
      })
    } else if (roll < 0.92) {
      ops.push({
        kind: 'cloneRollback',
        hostId,
        worktreeId: workspace,
        paneKey: `clone-pane-${id}`,
        marker: `clone-session-${id}`
      })
    } else if (roll < 0.95) {
      ops.push({
        kind: 'unflaggedNoRollback',
        hostId,
        worktreeId: workspace,
        paneKey: `unflagged-pane-${id}`,
        marker: `unflagged-session-${id}`
      })
    } else if (roll < 0.98 && knownTabs.length > 0) {
      const target = pick(knownTabs)
      const destHost = pick(PARTITIONS.filter((candidate) => candidate !== target.hostId))
      const destWs = pick(WORKSPACES_BY_HOST.get(destHost)!)
      const newTabId = `moved-tab-${id}`
      const newEntityId = `moved-entity-${id}`
      knownTabs.push({ hostId: destHost, workspace: destWs, tabId: newTabId })
      ops.push({
        kind: 'crossPartitionMove',
        fromHostId: target.hostId,
        toHostId: destHost,
        command: {
          type: 'moveTabToWorkspace',
          workspace: target.workspace,
          toWorkspace: destWs,
          tabs: [{ tabId: target.tabId, newTabId, newEntityId }],
          groupId: `dest-group-${id}`
        }
      })
    } else if (knownTabs.some((t) => t.ptyId && t.leafId)) {
      const target = pick(knownTabs.filter((t) => t.ptyId && t.leafId))
      ops.push({
        kind: 'retirePty',
        hostId: target.hostId,
        worktreeId: target.workspace,
        tabId: target.tabId,
        leafId: target.leafId!,
        ptyId: target.ptyId!
      })
    } else if (knownTabs.some((t) => t.leafId)) {
      const target = pick(knownTabs.filter((t) => t.leafId))
      ops.push({
        kind: 'layout',
        hostId: target.hostId,
        command: {
          type: 'sleep',
          workspace: target.workspace,
          paneKeys: [`${target.tabId}:${target.leafId!}`],
          records: [],
          recordOnly: true
        }
      })
    }
  }
  return ops
}

describe('durable mutation group commit', () => {
  it('matches sequential execution end state across 30 randomized seeds, 4 partitions, and injected failures', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (let seed = 1; seed <= 30; seed++) {
        const rng = mulberry32(seed * 7919)
        let seqId = 100
        const nextId = () => seqId++
        const seq = await createMultiPartitionStore()
        const batched = await createMultiPartitionStore()

        const knownTabs: {
          hostId: ExecutionHostId
          workspace: string
          tabId: string
          leafId?: string
          ptyId?: string
        }[] = []
        let seedIdx = 1
        for (const hostId of PARTITIONS) {
          for (const workspace of WORKSPACES_BY_HOST.get(hostId)!) {
            for (let i = 0; i < 2; i++) {
              knownTabs.push({
                hostId,
                workspace,
                tabId: `seed-tab-${seedIdx}`,
                leafId: deterministicUuid(seedIdx)
              })
              seedIdx++
            }
          }
        }

        for (let round = 0; round < 5; round++) {
          const opCount = 8 + Math.floor(rng() * 10)
          const ops = generateRoundOps(rng, nextId, knownTabs, opCount)
          const injectFailure = round === 2 || (round === 4 && seed % 2 === 0)

          if (injectFailure) {
            seq.authority.setFailAllWrites(true)
            batched.authority.setFailAllWrites(true)
            for (const op of ops) {
              await executeOp(seq.store, op).catch(() => {})
            }
            await Promise.allSettled(ops.map((op) => executeOp(batched.store, op)))
            seq.authority.setFailAllWrites(false)
            batched.authority.setFailAllWrites(false)
            await seq.store.flushPendingOrThrowAsync()
            await batched.store.flushPendingOrThrowAsync()
          } else {
            const seqResults: unknown[] = []
            for (const op of ops) {
              seqResults.push(await executeOp(seq.store, op))
            }
            const gate = batched.authority.pause()
            const firstPromise = executeOp(batched.store, ops[0]!)
            const restPromises = ops.slice(1).map((op) => executeOp(batched.store, op))
            gate.finish.resolve()
            const batchResults = await Promise.all([firstPromise, ...restPromises])
            expect(normalizeDynamicFields(batchResults)).toEqual(normalizeDynamicFields(seqResults))
          }

          expect(snapshotStore(batched), `seed=${seed} round=${round}`).toEqual(snapshotStore(seq))
        }

        await releaseOpenStores()
      }
    } finally {
      errSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('commits layout and terminal bindings atomically in one worker write and never replies before disk ack', async () => {
    const harness = await createMultiPartitionStore()
    const hostId = PARTITIONS[0]!
    const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
    const tabId = 'atomic-tab'
    const leafId = deterministicUuid(9001)
    const ptyId = 'pty-atomic-9001'

    const gate = harness.authority.pause()
    let settled = 0
    const p1 = harness.store
      .applyLayoutCommand({ type: 'createTerminalTab', workspace, tabId, leafId }, [hostId])
      .then((res) => {
        settled++
        return res
      })
    const p2 = harness.store
      .persistPtyBinding({ worktreeId: workspace, tabId, leafId, ptyId, mayCreate: false }, hostId)
      .then((res) => {
        settled++
        return res
      })
    const p3 = harness.store
      .applyLayoutCommand(
        { type: 'renameTab', workspace, tabId, kind: 'custom', title: 'bound-and-named' },
        [hostId]
      )
      .then((res) => {
        settled++
        return res
      })

    await gate.started.promise
    await Promise.resolve()
    expect(settled).toBe(0)

    gate.finish.resolve()
    const [r1, r2, r3] = await Promise.all([p1, p2, p3])
    expect(r1).toMatchObject({ ok: true })
    expect(r2).toBe(true)
    expect(r3).toMatchObject({ ok: true })

    const disk = harness.readDiskState()
    const diskSession = disk.workspaceSession
    const savedTab = diskSession.tabsByWorktree[workspace]?.find((t) => t.id === tabId)
    expect(savedTab?.customTitle).toBe('bound-and-named')
    expect(diskSession.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId]).toBe(ptyId)
  })

  it('orders cross-partition tab moves before subsequent edits and saves both partitions atomically', async () => {
    const harness = await createMultiPartitionStore()
    const fromHost = PARTITIONS[0]!
    const toHost = PARTITIONS[1]!
    const fromWs = WORKSPACES_BY_HOST.get(fromHost)![0]!
    const toWs = WORKSPACES_BY_HOST.get(toHost)![0]!
    const destGroupId = harness.store.getWorkspaceSession(toHost).tabGroups?.[toWs]?.[0]?.id
    expect(destGroupId).toBeTruthy()

    const opened = await harness.store.applyLayoutCommand(
      {
        type: 'openEditorTab',
        workspace: fromWs,
        tabId: 'move-source-ed',
        fileId: '/tmp/move-source.ts',
        contentType: 'editor',
        file: {
          filePath: '/tmp/move-source.ts',
          relativePath: 'move-source.ts',
          language: 'typescript'
        }
      },
      [fromHost]
    )
    expect(opened).toMatchObject({ ok: true })

    const gate = harness.authority.pause()
    let settled = 0
    const pMove = harness.store
      .moveTabToWorkspaceAcrossPartitions(
        {
          type: 'moveTabToWorkspace',
          workspace: fromWs,
          toWorkspace: toWs,
          tabs: [
            {
              tabId: 'move-source-ed',
              newTabId: 'moved-tab-1',
              newEntityId: '/tmp/move-source.ts'
            }
          ],
          groupId: destGroupId!
        },
        fromHost,
        toHost
      )
      .then((res) => {
        settled++
        return res
      })
    const pPinAfter = harness.store
      .applyLayoutCommand(
        { type: 'setTabProps', workspace: toWs, tabId: 'moved-tab-1', isPinned: true },
        [toHost]
      )
      .then((res) => {
        settled++
        return res
      })

    await gate.started.promise
    await Promise.resolve()
    expect(settled).toBe(0)

    gate.finish.resolve()
    const [moveRes, pinRes] = await Promise.all([pMove, pPinAfter])
    expect(moveRes).toMatchObject({ ok: true })
    expect(pinRes).toMatchObject({ ok: true })

    const disk = harness.readDiskState()
    const localUnified = disk.workspaceSession.unifiedTabs?.[fromWs]
    const remoteUnified = disk.workspaceSessionsByHostId?.[toHost]?.unifiedTabs?.[toWs]
    expect(localUnified?.some((t) => t.id === 'move-source-ed')).toBe(false)
    expect(remoteUnified?.find((t) => t.id === 'moved-tab-1')?.isPinned).toBe(true)
  })

  it('rolls back a failed batch in reverse order, republishes, rejects all commands, and recovers on the next write', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const harness = await createMultiPartitionStore()
    const hostId = PARTITIONS[0]!
    const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
    const before = snapshotStore(harness)
    const tabId = 'rollback-tab'
    const leafId = deterministicUuid(9100)

    const publishedHosts: (readonly string[] | null)[] = []
    const unsub = harness.store.onWorkspaceSessionOperationEnded((hosts) =>
      publishedHosts.push(hosts)
    )
    try {
      harness.authority.failNextWrite()
      const results = await Promise.allSettled([
        harness.store.applyLayoutCommand({ type: 'createTerminalTab', workspace, tabId, leafId }, [
          hostId
        ]),
        harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace, tabId, kind: 'custom', title: 'v1' },
          [hostId]
        ),
        harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace, tabId, kind: 'custom', title: 'v2' },
          [hostId]
        ),
        harness.store.applyLayoutCommand(
          { type: 'setTabProps', workspace, tabId, isPinned: true },
          [hostId]
        )
      ])

      expect(results.every((entry) => entry.status === 'rejected')).toBe(true)
      expect(publishedHosts.at(-1)).toBeNull()
      expect(snapshotStore(harness)).toEqual(before)

      const followUp = await harness.store.applyLayoutCommand(
        { type: 'createTerminalTab', workspace, tabId: 'after-rollback', leafId },
        [hostId]
      )
      expect(followUp).toMatchObject({ ok: true })
    } finally {
      unsub()
      errSpy.mockRestore()
    }
  })

  it('keeps closes closed and retries while rolling back surrounding rollbackable commands cleanly', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const harness = await createMultiPartitionStore()
      const hostId = PARTITIONS[0]!
      const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
      const keptTab = 'seed-tab-1'
      const closedTab = 'seed-tab-2'

      harness.authority.setFailAllWrites(true)
      const [beforeRename, closeOutcome, afterRename] = await Promise.allSettled([
        harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace, tabId: keptTab, kind: 'custom', title: 'before-close' },
          [hostId]
        ),
        harness.store.applyLayoutCommand(
          { type: 'closeTabs', workspace, tabIds: [closedTab], force: true },
          [hostId]
        ),
        harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace, tabId: keptTab, kind: 'custom', title: 'after-close' },
          [hostId]
        )
      ])

      expect(beforeRename.status).toBe('rejected')
      expect(closeOutcome.status).toBe('fulfilled')
      expect(afterRename.status).toBe('rejected')

      harness.authority.setFailAllWrites(false)
      await harness.store.flushPendingOrThrowAsync()

      const tabs = harness.store.getWorkspaceSession(hostId).tabsByWorktree[workspace] ?? []
      expect(tabs.map((t) => t.id)).toEqual([keptTab])
      expect(tabs[0]?.customTitle).toBeNull()
    } finally {
      errSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('bounds each group-commit batch so batch 1 replies without waiting on batch 2, and isolates a mid-burst failure', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    vi.setSystemTime(1_700_000_000_000)
    try {
      const harness = await createMultiPartitionStore()
      const hostId = PARTITIONS[0]!
      const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
      const tabId = 'seed-tab-1'

      const gate0 = harness.authority.pause()
      const trigger = harness.store.applyLayoutCommand(
        { type: 'renameTab', workspace, tabId, kind: 'custom', title: 'trigger' },
        [hostId]
      )
      await gate0.started.promise

      const totalQueued = MAX_DURABLE_MUTATION_BATCH_SIZE + 40
      let batch1Settled = 0
      let batch2Settled = 0
      const queued: Promise<unknown>[] = []
      for (let i = 0; i < totalQueued; i++) {
        const p = harness.store
          .applyLayoutCommand(
            { type: 'renameTab', workspace, tabId, kind: 'custom', title: `burst-${i}` },
            [hostId]
          )
          .then((res) => {
            if (i < MAX_DURABLE_MUTATION_BATCH_SIZE) {
              batch1Settled++
            } else {
              batch2Settled++
            }
            return res
          })
        queued.push(p)
      }

      const gate1 = harness.authority.pause()
      gate0.finish.resolve()
      await trigger
      await gate1.started.promise

      const gate2 = harness.authority.pause()
      gate1.finish.resolve()
      await gate2.started.promise

      await Promise.all(queued.slice(0, MAX_DURABLE_MUTATION_BATCH_SIZE))
      expect(batch1Settled).toBe(MAX_DURABLE_MUTATION_BATCH_SIZE)
      expect(batch2Settled).toBe(0)

      harness.authority.failNextWrite()
      gate2.finish.resolve()
      const batch2Results = await Promise.allSettled(queued.slice(MAX_DURABLE_MUTATION_BATCH_SIZE))
      expect(batch2Results.every((entry) => entry.status === 'rejected')).toBe(true)
      const saved = harness.store
        .getWorkspaceSession(hostId)
        .tabsByWorktree[workspace]?.find((t) => t.id === tabId)
      expect(saved?.customTitle).toBe(`burst-${MAX_DURABLE_MUTATION_BATCH_SIZE - 1}`)
    } finally {
      errSpy.mockRestore()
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
})
