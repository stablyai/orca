// Verifies group-commit rollback never leaves a stale multi-slot refs-cache entry keyed by partition id.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../shared/workspace-layout/layout-fallback-counters'
import {
  buildFreshSessionRefsForSession,
  cachedSessionRefsForSession
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import {
  MAX_SLICED_WORKSPACES,
  type SessionRefsIndex
} from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  cleanupMultiPartitionStores,
  createMultiPartitionStore,
  deterministicUuid,
  PARTITIONS,
  WORKSPACES_BY_HOST
} from './durable-mutation-group-commit.test-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

afterEach(async () => {
  await cleanupMultiPartitionStores()
})

function expectRefsMatchOracle(
  session: WorkspaceSessionState,
  partitionId: WorkspaceSessionPartitionId
): void {
  const cached = cachedSessionRefsForSession(session, partitionId)
  const fresh: SessionRefsIndex | null = buildFreshSessionRefsForSession(session)
  expect(cached).not.toBeNull()
  expect(fresh).not.toBeNull()
  const cachedEntries = [...cached!.refs.entries()]
    .map(([key, refs]) => [key, [...refs].sort()] as const)
    .sort(([left], [right]) => left.localeCompare(right))
  const freshEntries = [...fresh!.entries()]
    .map(([key, refs]) => [key, [...refs].sort()] as const)
    .sort(([left], [right]) => left.localeCompare(right))
  expect(cachedEntries).toEqual(freshEntries)
  for (const [, refs] of freshEntries) {
    for (const ref of refs) {
      expect([...cached!.refs.keysFor(ref)].sort()).toEqual([...fresh!.keysFor(ref)].sort())
    }
  }
}

describe('group-commit rollback session-refs cache coherence', () => {
  it('clears rolled-back partition slots on failed batch write, preserves untouched partitions, and matches oracle on next commands', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createMultiPartitionStore()
      const localHost = PARTITIONS[0]!
      const hostA = PARTITIONS[1]!
      const hostB = PARTITIONS[2]!
      const [localWs1, localWs2] = WORKSPACES_BY_HOST.get(localHost)!
      const [hostAWs1] = WORKSPACES_BY_HOST.get(hostA)!
      const localSeedTab =
        harness.store.getWorkspaceSession(localHost).tabsByWorktree[localWs1]![0]!
      const localSeedLeaf =
        harness.store.getWorkspaceSession(localHost).terminalLayoutsByTabId[localSeedTab.id]!
          .activeLeafId!

      // Warm slots for local, hostA, and untouched hostB.
      expectRefsMatchOracle(harness.store.getWorkspaceSession(localHost), localHost)
      expectRefsMatchOracle(harness.store.getWorkspaceSession(hostA), hostA)
      expectRefsMatchOracle(harness.store.getWorkspaceSession(hostB), hostB)

      // Fail disk writes during a multi-command batch touching local and hostA so slots advance mid-batch then roll back.
      harness.authority.setFailAllWrites(true)
      const batchResults = await Promise.allSettled([
        harness.store.applyLayoutCommand(
          {
            type: 'createTerminalTab',
            workspace: localWs1,
            tabId: 'rolled-back-local-tab-1',
            leafId: deterministicUuid(9501)
          },
          [localHost]
        ),
        harness.store.applyLayoutCommand(
          {
            type: 'splitPane',
            workspace: localWs1,
            tabId: localSeedTab.id,
            leafId: localSeedLeaf,
            newLeafId: deterministicUuid(9502),
            direction: 'horizontal'
          },
          [localHost]
        ),
        harness.store.applyLayoutCommand(
          {
            type: 'createTerminalTab',
            workspace: localWs2,
            tabId: 'rolled-back-local-tab-2',
            leafId: deterministicUuid(9503)
          },
          [localHost]
        ),
        harness.store.applyLayoutCommand(
          {
            type: 'createTerminalTab',
            workspace: hostAWs1,
            tabId: 'rolled-back-hostA-tab-1',
            leafId: deterministicUuid(9504)
          },
          [hostA]
        )
      ])
      expect(batchResults.every((entry) => entry.status === 'rejected')).toBe(true)

      harness.authority.setFailAllWrites(false)

      // Untouched hostB stays warm (0 full scans on read).
      resetLayoutFallbackCounters()
      expectRefsMatchOracle(harness.store.getWorkspaceSession(hostB), hostB)
      expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(0)

      // Rolled-back partitions match the fresh oracle with zero phantom refs from rolled-back tabs/leaves.
      expectRefsMatchOracle(harness.store.getWorkspaceSession(localHost), localHost)
      expectRefsMatchOracle(harness.store.getWorkspaceSession(hostA), hostA)
      expect(
        cachedSessionRefsForSession(
          harness.store.getWorkspaceSession(localHost),
          localHost
        )!.refs.keysFor('tab:rolled-back-local-tab-1').size
      ).toBe(0)

      // Next commands on rolled-back partitions succeed, match oracle, and resume 0-full-scan incremental lineage.
      const nextLocal = await harness.store.applyLayoutCommand(
        {
          type: 'createTerminalTab',
          workspace: localWs1,
          tabId: 'post-rollback-local-tab-1',
          leafId: deterministicUuid(9511)
        },
        [localHost]
      )
      expect(nextLocal.ok).toBe(true)
      const nextHostA = await harness.store.applyLayoutCommand(
        {
          type: 'createTerminalTab',
          workspace: hostAWs1,
          tabId: 'post-rollback-hostA-tab-1',
          leafId: deterministicUuid(9512)
        },
        [hostA]
      )
      expect(nextHostA.ok).toBe(true)

      resetLayoutFallbackCounters()
      expectRefsMatchOracle(harness.store.getWorkspaceSession(localHost), localHost)
      expectRefsMatchOracle(harness.store.getWorkspaceSession(hostA), hostA)
      expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(0)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('evicts the slot on mid-batch throw restorePartitionRefs so restored prefix matches oracle', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createMultiPartitionStore()
      const localHost = PARTITIONS[0]!
      const [localWs1] = WORKSPACES_BY_HOST.get(localHost)!

      expectRefsMatchOracle(harness.store.getWorkspaceSession(localHost), localHost)

      const prefixPromise = harness.store.applyLayoutCommand(
        {
          type: 'createTerminalTab',
          workspace: localWs1,
          tabId: 'prefix-kept-tab',
          leafId: deterministicUuid(9601)
        },
        [localHost]
      )
      const throwingPromise = harness.store.runDurableMutation(
        () => {
          const prev = harness.store.getWorkspaceSession(localHost)
          const mutated: WorkspaceSessionState = {
            ...prev,
            tabsByWorktree: {
              ...prev.tabsByWorktree,
              [localWs1]: [
                ...(prev.tabsByWorktree[localWs1] ?? []),
                {
                  id: 'phantom-thrown-tab',
                  ptyId: null,
                  worktreeId: localWs1,
                  title: 'Phantom',
                  customTitle: null,
                  color: null,
                  sortOrder: 99,
                  createdAt: 1
                }
              ]
            }
          }
          harness.store.setWorkspaceSession(mutated, localHost)
          // Advance the refs slot onto the doomed mutated session before throwing.
          cachedSessionRefsForSession(mutated, localHost)
          throw new Error('simulated mid-batch throw')
        },
        { batchable: true }
      )

      const [prefixRes, throwRes] = await Promise.allSettled([prefixPromise, throwingPromise])
      expect(prefixRes.status).toBe('fulfilled')
      expect(throwRes.status).toBe('rejected')

      const restored = harness.store.getWorkspaceSession(localHost)
      expect(restored.tabsByWorktree[localWs1]?.some((t) => t.id === 'prefix-kept-tab')).toBe(true)
      expect(restored.tabsByWorktree[localWs1]?.some((t) => t.id === 'phantom-thrown-tab')).toBe(
        false
      )
      expectRefsMatchOracle(restored, localHost)
      expect(
        cachedSessionRefsForSession(restored, localHost)!.refs.keysFor('tab:phantom-thrown-tab')
          .size
      ).toBe(0)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('re-caches cleanly when a failing batch grows a partition past MAX_SLICED_WORKSPACES and rolls back', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createMultiPartitionStore()
      const hostC = PARTITIONS[3]!

      // Seed exactly MAX_SLICED_WORKSPACES workspaces on hostC.
      const seedCount = MAX_SLICED_WORKSPACES - WORKSPACES_BY_HOST.get(hostC)!.length
      const seedCommands = Array.from({ length: seedCount }, (_, index) =>
        harness.store.applyLayoutCommand(
          {
            type: 'createTerminalTab',
            workspace: `repo-c::/tmp/wt-c-extra-${index}`,
            tabId: `seed-c-extra-${index}`,
            leafId: deterministicUuid(9700 + index)
          },
          [hostC]
        )
      )
      await Promise.all(seedCommands)
      expectRefsMatchOracle(harness.store.getWorkspaceSession(hostC), hostC)

      // Failing batch adds a 65th workspace (> MAX_SLICED_WORKSPACES) and reads refs before rolling back to 64.
      harness.authority.setFailAllWrites(true)
      const [add65, add66] = await Promise.allSettled([
        harness.store.applyLayoutCommand(
          {
            type: 'createTerminalTab',
            workspace: 'repo-c::/tmp/wt-c-overflow-65',
            tabId: 'overflow-tab-65',
            leafId: deterministicUuid(9801)
          },
          [hostC]
        ),
        harness.store.applyLayoutCommand(
          {
            type: 'createTerminalTab',
            workspace: 'repo-c::/tmp/wt-c-overflow-66',
            tabId: 'overflow-tab-66',
            leafId: deterministicUuid(9802)
          },
          [hostC]
        )
      ])
      expect(add65.status).toBe('rejected')
      expect(add66.status).toBe('rejected')

      harness.authority.setFailAllWrites(false)
      expectRefsMatchOracle(harness.store.getWorkspaceSession(hostC), hostC)

      // Two consecutive post-rollback commands on the 64-workspace partition must re-cache (0 full scans on the 2nd).
      const after1 = await harness.store.applyLayoutCommand(
        {
          type: 'createTerminalTab',
          workspace: WORKSPACES_BY_HOST.get(hostC)![0]!,
          tabId: 'post-65-rollback-1',
          leafId: deterministicUuid(9811)
        },
        [hostC]
      )
      expect(after1.ok).toBe(true)
      resetLayoutFallbackCounters()
      expectRefsMatchOracle(harness.store.getWorkspaceSession(hostC), hostC)
      const after2 = await harness.store.applyLayoutCommand(
        {
          type: 'createTerminalTab',
          workspace: WORKSPACES_BY_HOST.get(hostC)![0]!,
          tabId: 'post-65-rollback-2',
          leafId: deterministicUuid(9812)
        },
        [hostC]
      )
      expect(after2.ok).toBe(true)
      expectRefsMatchOracle(harness.store.getWorkspaceSession(hostC), hostC)
      expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(0)
    } finally {
      errSpy.mockRestore()
    }
  })
})
