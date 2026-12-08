// Rollback-safety, mid-batch throw, snapshot-file ordering, and apply-time-bound tests for
// bounded group commit on PrimaryStateWriteOperations.runDurableMutation.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../store'
import {
  buildFreshSessionRefsForSession,
  cachedSessionRefsForSession
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import * as scrollbackMigration from '../../../pty/scrollback/terminal-scrollback-snapshot-async-migration'
import { cloneWorkspaceSessionState } from '../../restoring-sessions/session-owner-fields'
import { closeLeafOrTab } from '../../terminal-topology/terminal-topology-commit'
import { MAX_DURABLE_MUTATION_BATCH_APPLY_MS } from './primary-state-writes'
import {
  cleanupMultiPartitionStores,
  createMultiPartitionStore,
  deterministicUuid,
  executeOp,
  PARTITIONS,
  snapshotStore,
  WORKSPACES_BY_HOST
} from './durable-mutation-group-commit.test-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

afterEach(async () => {
  vi.useRealTimers()
  await cleanupMultiPartitionStores()
})

describe('durable mutation group commit rollback and bounds', () => {
  it('isolates an unflagged no-rollback closeLeafOrTab as a barrier so a preceding rejected createTerminalTab unwinds cleanly', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const hostId of [PARTITIONS[0]!, PARTITIONS[1]!]) {
        const harness = await createMultiPartitionStore()
        const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
        const existingTab = harness.store.getWorkspaceSession(hostId).tabsByWorktree[workspace]![0]!
        const rejectedTabId = 'must-not-leak-tab'
        const leafId = deterministicUuid(9201)

        harness.authority.setFailAllWrites(true)
        const pCreate = harness.store.applyLayoutCommand(
          { type: 'createTerminalTab', workspace, tabId: rejectedTabId, leafId },
          [hostId]
        )
        const pUnflaggedClose = harness.store.runDurableMutation(
          closeLeafOrTab({
            worktreeId: workspace,
            target: { kind: 'tab', tabId: existingTab.id },
            options: { force: true, allowMissing: true },
            requestedSession: null,
            ownerMatches: () => true,
            hostIds: () => [hostId],
            getSession: (id) => harness.store.getWorkspaceSession(id),
            setSession: (session, id) => harness.store.setWorkspaceSession(session, id),
            onClosed: () => {}
          })
        )

        const [createRes, closeRes] = await Promise.allSettled([pCreate, pUnflaggedClose])
        expect(createRes.status).toBe('rejected')
        expect(closeRes.status).toBe('rejected')

        harness.authority.setFailAllWrites(false)
        // Recovery flush must persist only the unrolled-back close, never the rejected tab.
        await harness.store.flushPendingOrThrowAsync()
        const memSession = harness.store.getWorkspaceSession(hostId)
        expect(memSession.tabsByWorktree[workspace]?.some((t) => t.id === rejectedTabId)).toBe(
          false
        )
        expect(memSession.unifiedTabs?.[workspace]?.some((t) => t.id === rejectedTabId)).toBe(false)
        expect(
          memSession.tabGroups?.[workspace]?.some((g) => g.tabOrder.includes(rejectedTabId))
        ).toBe(false)
        expect(memSession.terminalLayoutsByTabId[rejectedTabId]).toBeUndefined()
        expect(memSession.tabsByWorktree[workspace]?.some((t) => t.id === existingTab.id)).toBe(
          false
        )

        const disk = harness.readDiskState()
        const diskSession =
          hostId === PARTITIONS[0]
            ? disk.workspaceSession
            : disk.workspaceSessionsByHostId?.[hostId]
        expect(diskSession?.tabsByWorktree[workspace]?.some((t) => t.id === rejectedTabId)).toBe(
          false
        )
        expect(diskSession?.tabsByWorktree[workspace]?.some((t) => t.id === existingTab.id)).toBe(
          false
        )
      }
    } finally {
      errSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('isolates a clone-returning rollback as a barrier so a preceding rejected createTerminalTab unwinds on local or remote hosts', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const hostId of [PARTITIONS[0]!, PARTITIONS[1]!]) {
        const harness = await createMultiPartitionStore()
        const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
        const before = snapshotStore(harness)
        const rejectedTabId = 'clone-rollback-victim-tab'
        const leafId = deterministicUuid(9202)

        harness.authority.setFailAllWrites(true)
        const results = await Promise.allSettled([
          harness.store.applyLayoutCommand(
            { type: 'createTerminalTab', workspace, tabId: rejectedTabId, leafId },
            [hostId]
          ),
          executeOp(harness.store, {
            kind: 'cloneRollback',
            hostId,
            worktreeId: workspace,
            paneKey: 'clone-pane-victim',
            marker: 'clone-session-victim'
          })
        ])
        expect(results.every((entry) => entry.status === 'rejected')).toBe(true)

        harness.authority.setFailAllWrites(false)
        await harness.store.flushPendingOrThrowAsync()
        expect(snapshotStore(harness)).toEqual(before)
      }
    } finally {
      errSpy.mockRestore()
    }
  })

  it('isolates flagged runtime closeLeafOrTab from a preceding createTerminalTab on write failure', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createMultiPartitionStore()
      const hostId = PARTITIONS[0]!
      const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
      const rejectedTabId = 'before-runtime-close-tab'
      const leafId = deterministicUuid(9203)

      harness.authority.setFailAllWrites(true)
      const [createRes, closeRes] = await Promise.allSettled([
        harness.store.applyLayoutCommand(
          { type: 'createTerminalTab', workspace, tabId: rejectedTabId, leafId },
          [hostId]
        ),
        executeOp(harness.store, {
          kind: 'runtimeClose',
          hostId,
          worktreeId: workspace,
          tabId: 'seed-tab-2'
        })
      ])
      expect(createRes.status).toBe('rejected')
      expect(closeRes.status).toBe('rejected')

      harness.authority.setFailAllWrites(false)
      await harness.store.flushPendingOrThrowAsync()
      const tabs = harness.store.getWorkspaceSession(hostId).tabsByWorktree[workspace] ?? []
      expect(tabs.map((t) => t.id)).toEqual(['seed-tab-1'])
    } finally {
      errSpy.mockRestore()
    }
  })

  it('persists the clean applied prefix before freezing when a later mutation throws mid-batch', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createMultiPartitionStore()
      const hostId = PARTITIONS[0]!
      const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
      const prefixTabId = 'saved-prefix-tab'
      const prefixLeafId = deterministicUuid(9204)

      const gate = harness.authority.pause()
      const trigger = harness.store.applyLayoutCommand(
        { type: 'renameTab', workspace, tabId: 'seed-tab-1', kind: 'custom', title: 'trigger' },
        [hostId]
      )
      await gate.started.promise

      const pPrefixCreate = harness.store.applyLayoutCommand(
        { type: 'createTerminalTab', workspace, tabId: prefixTabId, leafId: prefixLeafId },
        [hostId]
      )
      const pThrow = harness.store.runDurableMutation(
        () => {
          // Mutate session before throwing to verify partial thrower state is stripped before prefix save.
          const current = harness.store.getWorkspaceSession(hostId)
          harness.store.setWorkspaceSession(
            {
              ...current,
              sleepingAgentSessionsByPaneKey: {
                ...current.sleepingAgentSessionsByPaneKey,
                'corrupt-pane': {
                  paneKey: 'corrupt-pane',
                  worktreeId: workspace,
                  agent: 'claude',
                  providerSession: { key: 'session_id', id: 'must-not-save' },
                  prompt: '',
                  state: 'done',
                  capturedAt: 1,
                  updatedAt: 1
                }
              }
            },
            hostId
          )
          throw new Error('boom-mid-batch')
        },
        { batchable: true }
      )
      const pAfter = harness.store.applyLayoutCommand(
        { type: 'renameTab', workspace, tabId: 'seed-tab-1', kind: 'custom', title: 'after-throw' },
        [hostId]
      )

      gate.finish.resolve()
      await trigger
      const [prefixRes, throwRes, afterRes] = await Promise.allSettled([
        pPrefixCreate,
        pThrow,
        pAfter
      ])
      expect(prefixRes.status).toBe('fulfilled')
      expect(throwRes.status).toBe('rejected')
      if (throwRes.status === 'rejected') {
        expect(String(throwRes.reason)).toContain('boom-mid-batch')
      }
      expect(afterRes.status).toBe('rejected')

      const disk = harness.readDiskState()
      expect(
        disk.workspaceSession.tabsByWorktree[workspace]?.some((t) => t.id === prefixTabId)
      ).toBe(true)
      expect(disk.workspaceSession.sleepingAgentSessionsByPaneKey?.['corrupt-pane']).toBeUndefined()
      expect(
        disk.workspaceSession.tabsByWorktree[workspace]?.find((t) => t.id === 'seed-tab-1')
          ?.customTitle
      ).toBe('trigger')
    } finally {
      errSpy.mockRestore()
    }
  })

  it('waits for newly staged pendingSnapshotFileWork when a late joiner enters an open batch', async () => {
    const harness = await createMultiPartitionStore()
    const hostId = PARTITIONS[0]!
    const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
    const originalMigrate =
      scrollbackMigration.migrateWorkspaceSessionTerminalScrollbackSnapshotsAsync
    let releaseMigration!: () => void
    const migrationStarted = new Promise<void>((resolve) => {
      vi.spyOn(
        scrollbackMigration,
        'migrateWorkspaceSessionTerminalScrollbackSnapshotsAsync'
      ).mockImplementation(async (session, storage) => {
        resolve()
        await new Promise<void>((done) => {
          releaseMigration = done
        })
        return originalMigrate(session, storage)
      })
    })

    try {
      const gate0 = harness.authority.pause()
      const trigger = harness.store.applyLayoutCommand(
        { type: 'renameTab', workspace, tabId: 'seed-tab-1', kind: 'custom', title: 'init' },
        [hostId]
      )
      await gate0.started.promise

      let firstAdmitted = false
      let secondAdmitted = false
      const p1 = harness.store.runDurableMutation(
        () => {
          firstAdmitted = true
          return { value: 'e1', rollback: () => {} }
        },
        { batchable: true }
      )

      // Stage unload scrollback work AFTER p1 opened the batch and BEFORE p2 joins it.
      const stagedSession = cloneWorkspaceSessionState(harness.store.getWorkspaceSession(hostId))
      const leafId = deterministicUuid(1)
      stagedSession.terminalLayoutsByTabId['seed-tab-1'] = {
        ...stagedSession.terminalLayoutsByTabId['seed-tab-1']!,
        buffersByLeafId: { [leafId]: 'staged-scrollback' }
      }
      harness.store.stageWorkspaceSessionBeforeUnload(stagedSession, hostId)
      await migrationStarted

      const p2 = harness.store.runDurableMutation(
        () => {
          secondAdmitted = true
          return { value: 'e2', rollback: () => {} }
        },
        { batchable: true }
      )

      gate0.finish.resolve()
      await trigger
      for (let i = 0; i < 10; i++) {
        await Promise.resolve()
      }
      expect(firstAdmitted).toBe(false)
      expect(secondAdmitted).toBe(false)

      releaseMigration()
      await expect(Promise.all([p1, p2])).resolves.toEqual(['e1', 'e2'])
      expect(firstAdmitted).toBe(true)
      expect(secondAdmitted).toBe(true)
      expect(
        harness.store.getWorkspaceSession(hostId).terminalLayoutsByTabId['seed-tab-1']
          ?.scrollbackRefsByLeafId?.[leafId]
      ).toBeTruthy()
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('splits an open batch when synchronous apply time reaches the time bound so chunk 1 replies without waiting on chunk 2', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    vi.setSystemTime(1_700_000_000_000)
    const harness = await createMultiPartitionStore()
    const hostId = PARTITIONS[0]!
    const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!

    const gate0 = harness.authority.pause()
    const trigger = harness.store.applyLayoutCommand(
      { type: 'renameTab', workspace, tabId: 'seed-tab-1', kind: 'custom', title: 'trigger' },
      [hostId]
    )
    await gate0.started.promise

    let chunk1Settled = 0
    let chunk2Settled = 0
    const p1 = harness.store
      .runDurableMutation(
        () => {
          vi.advanceTimersByTime(MAX_DURABLE_MUTATION_BATCH_APPLY_MS + 5)
          return { value: 'c1', rollback: () => {} }
        },
        { batchable: true }
      )
      .then((res) => {
        chunk1Settled++
        return res
      })
    const p2 = harness.store
      .runDurableMutation(() => ({ value: 'c2', rollback: () => {} }), { batchable: true })
      .then((res) => {
        chunk2Settled++
        return res
      })

    const gate1 = harness.authority.pause()
    gate0.finish.resolve()
    await trigger
    await gate1.started.promise

    const gate2 = harness.authority.pause()
    gate1.finish.resolve()
    await gate2.started.promise

    await p1
    expect(chunk1Settled).toBe(1)
    expect(chunk2Settled).toBe(0)

    gate2.finish.resolve()
    await expect(p2).resolves.toBe('c2')
    expect(chunk2Settled).toBe(1)
  })

  it('never lets ptyBindingGenerations go backwards or repeat across a failed batch and subsequent bind', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createMultiPartitionStore()
      const hostId = PARTITIONS[0]!
      const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
      const tabId = 'seed-tab-1'
      const leafId = deterministicUuid(1)

      const observed: (number | undefined)[] = []
      const unsub = harness.store.onWorkspaceSessionOperationEnded(() => {
        observed.push(harness.store.getPtyBindingGeneration(hostId, leafId))
      })
      try {
        // Reproduces rename + persistPtyBinding in one failed batch followed by a real bind.
        harness.authority.failNextWrite()
        const failed = await Promise.allSettled([
          harness.store.applyLayoutCommand(
            { type: 'renameTab', workspace, tabId, kind: 'custom', title: 'will-rollback' },
            [hostId]
          ),
          harness.store.persistPtyBinding(
            { worktreeId: workspace, tabId, leafId, ptyId: 'pty-mono-1', mayCreate: false },
            hostId
          )
        ])
        expect(failed.every((r) => r.status === 'rejected')).toBe(true)

        const genAfterRollback = harness.store.getPtyBindingGeneration(hostId, leafId)
        expect(genAfterRollback).toBeDefined()

        await harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace, tabId, kind: 'custom', title: 'clean-write' },
          [hostId]
        )
        const rebound = await harness.store.persistPtyBinding(
          { worktreeId: workspace, tabId, leafId, ptyId: 'pty-mono-1', mayCreate: false },
          hostId
        )
        expect(rebound).toBe(true)

        const genAfterRebind = harness.store.getPtyBindingGeneration(hostId, leafId)!
        expect(genAfterRebind).toBeGreaterThan(genAfterRollback!)

        // Every defined published generation must be non-decreasing and each bind/rollback strictly advances.
        let maxSeen = 0
        for (const gen of observed) {
          if (gen === undefined) {
            continue
          }
          expect(gen).toBeGreaterThanOrEqual(maxSeen)
          maxSeen = gen
        }
        expect(observed.find((g) => g !== undefined)).toBe(1)
        expect(genAfterRollback).toBe(2)
        expect(genAfterRebind).toBe(3)
      } finally {
        unsub()
      }
    } finally {
      errSpy.mockRestore()
    }
  })

  it('preserves deliberate pty-rollback keep decisions when another writer rebinds the pane during a failed write', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createMultiPartitionStore()
      const hostId = PARTITIONS[0]!
      const workspace = WORKSPACES_BY_HOST.get(hostId)![0]!
      const tabId = 'seed-tab-1'
      const leafId = deterministicUuid(1)

      const gate = harness.authority.pause()
      const pendingBind = harness.store.persistPtyBinding(
        { worktreeId: workspace, tabId, leafId, ptyId: 'pty-first', mayCreate: false },
        hostId
      )
      await gate.started.promise

      // Simulate an out-of-band rebind (new tab generation) while the first write is in flight.
      const duringWrite = cloneWorkspaceSessionState(harness.store.getWorkspaceSession(hostId))
      duringWrite.tabsByWorktree[workspace] = (duringWrite.tabsByWorktree[workspace] ?? []).map(
        (tab) => (tab.id === tabId ? { ...tab, generation: (tab.generation ?? 0) + 1 } : tab)
      )
      harness.store.setWorkspaceSession(duringWrite, hostId)

      harness.authority.failNextWrite()
      gate.finish.resolve()
      await expect(pendingBind).rejects.toThrow('profile_state_write_failed')

      // rollbackFailedPtyBinding deliberately returns current unchanged when ownerState changed.
      const after = harness.store.getWorkspaceSession(hostId)
      expect(after.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId]).toBe('pty-first')
      expect(
        after.tabsByWorktree[workspace]?.find((tab) => tab.id === tabId)?.generation
      ).toBeGreaterThan(0)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('rolls back applyChatTabBatch on shared group-commit write failure and commits it before a mid-batch throwing neighbour', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const localHost = PARTITIONS[0]!
      const remoteHost = PARTITIONS[1]!
      const localWs = WORKSPACES_BY_HOST.get(localHost)![0]!
      const remoteWs = WORKSPACES_BY_HOST.get(remoteHost)![0]!
      const chatStep = (workspace: string, tabId: string, sessionId: string) => ({
        worktreeId: workspace,
        initialIds: { workspace, tabIds: [tabId], leafIds: [] },
        nextCommand: () => ({
          type: 'openAgentSessionTab' as const,
          workspace,
          sessionId,
          agent: 'claude' as const,
          tabId,
          createdAt: 10_000
        })
      })

      // Case 1: applyChatTabBatch coalesces with a neighbour in one group-commit write that fails.
      const harness = await createMultiPartitionStore()
      const before = snapshotStore(harness)
      const batchBefore = harness.authority.captures.length
      harness.authority.setFailAllWrites(true)

      const pChat = harness.store.applyChatTabBatch([
        { hostId: localHost, steps: [chatStep(localWs, 'chat-gc-local', 'sess-gc-local')] },
        { hostId: remoteHost, steps: [chatStep(remoteWs, 'chat-gc-remote', 'sess-gc-remote')] }
      ])
      const pNeighbour = harness.store.applyLayoutCommand(
        {
          type: 'createTerminalTab',
          workspace: localWs,
          tabId: 'neighbour-gc-tab',
          leafId: deterministicUuid(9401)
        },
        [localHost]
      )

      const [chatRes, neighbourRes] = await Promise.allSettled([pChat, pNeighbour])
      harness.authority.setFailAllWrites(false)
      expect(chatRes.status).toBe('rejected')
      expect(neighbourRes.status).toBe('rejected')
      expect(harness.authority.captures.length - batchBefore).toBe(1)
      expect(snapshotStore(harness)).toEqual(before)

      // Refs cache must stay exact after rollback so re-opening the same chat tab ids succeeds.
      for (const [hostId, workspace, tabId] of [
        [localHost, localWs, 'chat-gc-local'],
        [remoteHost, remoteWs, 'chat-gc-remote']
      ] as const) {
        const session = harness.store.getWorkspaceSession(hostId)
        const cached = cachedSessionRefsForSession(session, hostId)
        const fresh = buildFreshSessionRefsForSession(session)
        expect(cached).not.toBeNull()
        expect(fresh).not.toBeNull()
        expect([...(cached!.refs.get(workspace) ?? [])].sort()).toEqual(
          [...(fresh!.get(workspace) ?? [])].sort()
        )
        expect(cached!.refs.keysFor(`tab:${tabId}`).size).toBe(0)
      }
      const retry = await harness.store.applyChatTabBatch([
        { hostId: localHost, steps: [chatStep(localWs, 'chat-gc-local', 'sess-gc-local')] },
        { hostId: remoteHost, steps: [chatStep(remoteWs, 'chat-gc-remote', 'sess-gc-remote')] }
      ])
      expect(retry).toEqual({ refused: [], written: true })

      // Case 2: mid-batch throwing neighbour after applyChatTabBatch commits the chat prefix first.
      const throwHarness = await createMultiPartitionStore()
      const throwGate = throwHarness.authority.pause()
      const throwTrigger = throwHarness.store.applyLayoutCommand(
        { type: 'renameTab', workspace: localWs, tabId: 'seed-tab-1', kind: 'custom', title: 't1' },
        [localHost]
      )
      await throwGate.started.promise

      const pPrefixChat = throwHarness.store.applyChatTabBatch([
        { hostId: localHost, steps: [chatStep(localWs, 'chat-gc-prefix', 'sess-gc-prefix')] }
      ])
      const pThrowingNeighbour = throwHarness.store.runDurableMutation(
        () => {
          throw new Error('injected_chat_batch_neighbour_throw')
        },
        { batchable: true }
      )
      throwGate.finish.resolve()
      await throwTrigger

      const [prefixRes, throwRes] = await Promise.allSettled([pPrefixChat, pThrowingNeighbour])
      expect(prefixRes).toEqual({ status: 'fulfilled', value: { refused: [], written: true } })
      expect(throwRes.status).toBe('rejected')
      if (throwRes.status === 'rejected') {
        expect(String(throwRes.reason)).toContain('injected_chat_batch_neighbour_throw')
      }
      const persistedTabs =
        throwHarness.readDiskState().workspaceSession.unifiedTabs?.[localWs] ?? []
      expect(persistedTabs.some((t) => t.id === 'chat-gc-prefix')).toBe(true)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('requires a rollback by type for batchable mutating commits (H6)', () => {
    // Type-only assertion checked by typecheck:ci without executing against a store.
    const verifyBatchableTypes = (store: Pick<Store, 'runDurableMutation'>) => {
      // @ts-expect-error batchable mutating commits must supply an exact-reference rollback
      void store.runDurableMutation(() => ({ value: 'missing-rollback' }), { batchable: true })
      // Refusals (persist: false), durability fences (persist: 'if-dirty'), and keepOnWriteFailure remain valid.
      void store.runDurableMutation(() => ({ value: 'refused', persist: false }), {
        batchable: true
      })
      void store.runDurableMutation(() => ({ value: 'fence', persist: 'if-dirty' }), {
        batchable: true
      })
      void store.runDurableMutation(() => ({ value: 'kept' }), {
        batchable: true,
        keepOnWriteFailure: true
      })
      void store.runDurableMutation(() => ({ value: 'ok', rollback: () => {} }), {
        batchable: true
      })
    }
    expect(typeof verifyBatchableTypes).toBe('function')
  })
})
