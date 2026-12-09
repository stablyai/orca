import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { linkRecordWrite } from '@/store/record-transitions/keyed-record-transitions'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../../shared/workspace-layout/layout-fallback-counters'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import { forgetWindowLayoutCopies } from './main-owned-session-saves'
import { setWindowOwnership } from './main-owned-session-write-dedup.test-fixture'
import { buildWorkspaceSessionPatch } from './workspace-session-patch'
import {
  buildWorkspaceSessionHostSnapshots,
  buildHostSessionRouting,
  type SessionApi
} from './workspace-session-host-persistence'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'
import { verifyKeyedSessionWriteOracle } from './workspace-session-keyed-write-oracle'

function createNoopSessionApi(): SessionApi {
  return {
    get: vi.fn(async () => getDefaultWorkspaceSession()),
    patch: vi.fn(async () => {}),
    patchEntries: vi.fn(async () => ({ status: 'applied' as const }))
  }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('keyed session write oracle parity', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setWindowOwnership({ windowKey: MAIN_WINDOW_KEY, windowKind: 'main' })
    forgetWindowLayoutCopies()
    resetLayoutFallbackCounters()
  })

  afterEach(() => {
    forgetWindowLayoutCopies()
    setWindowOwnership(null)
    vi.useRealTimers()
  })

  it('matches exemption-free whole-split oracle across local/SSH focus, visit recency, tab focus, and strips non-local quit snapshot globals', async () => {
    const prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    try {
      const localRepo = {
        ...TEST_REPO,
        id: 'repo-local',
        executionHostId: 'local' as const
      }
      const sshRepo = {
        ...TEST_REPO,
        id: 'repo-ssh',
        connectionId: 'target-1',
        executionHostId: 'ssh:target-1' as const
      }
      const localWt0 = makeWorktree({
        id: 'repo-local::/wt-0',
        repoId: 'repo-local',
        path: '/wt-0'
      })
      const localWt1 = makeWorktree({
        id: 'repo-local::/wt-1',
        repoId: 'repo-local',
        path: '/wt-1'
      })
      const sshWt0 = makeWorktree({
        id: 'repo-ssh::/wt-0',
        repoId: 'repo-ssh',
        path: '/wt-0',
        hostId: 'ssh:target-1'
      })

      const store = createTestStore()
      seedStore(store, {
        repos: [localRepo, sshRepo],
        worktreesByRepo: { 'repo-local': [localWt0, localWt1], 'repo-ssh': [sshWt0] },
        activeRepoId: 'repo-local',
        activeWorktreeId: localWt0.id,
        activeWorkspaceKey: worktreeWorkspaceKey(localWt0.id),
        activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
        lastVisitedAtByWorktreeId: {
          [localWt0.id]: 1_700_000_000_000,
          [`ssh:target-1|${sshWt0.id}`]: 1_700_000_000_001
        },
        activeTabIdByWorktree: { [localWt0.id]: 't0', [localWt1.id]: 't1', [sshWt0.id]: 'ts0' },
        activeTabTypeByWorktree: {
          [localWt0.id]: 'terminal',
          [localWt1.id]: 'terminal',
          [sshWt0.id]: 'terminal'
        },
        tabsByWorktree: {
          [localWt0.id]: [
            {
              id: 't0',
              ptyId: null,
              worktreeId: localWt0.id,
              title: 'T0',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ],
          [localWt1.id]: [
            {
              id: 't1',
              ptyId: null,
              worktreeId: localWt1.id,
              title: 'T1',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 2
            }
          ],
          [sshWt0.id]: [
            {
              id: 'ts0',
              ptyId: null,
              worktreeId: sshWt0.id,
              title: 'TS0',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 3
            }
          ]
        },
        workspaceSessionReady: true,
        hydrationSucceeded: true
      })

      const acknowledged = new AcknowledgedWorkspaceSessionEntries()
      let flushNow: () => Promise<void> = async () => {}
      const unsub = subscribeWorkspaceSessionHostWrites({
        store,
        api: createNoopSessionApi(),
        acknowledged,
        debounceMs: 150,
        onReady: (controls) => {
          flushNow = controls.flushNow
        }
      })
      try {
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()
        resetLayoutFallbackCounters()

        // 1. Local focus + visit recency
        store.setState({
          activeWorktreeId: localWt1.id,
          activeWorkspaceKey: worktreeWorkspaceKey(localWt1.id),
          activeTabId: 't1'
        })
        store
          .getState()
          .markWorktreeVisited(localWt1.id, 1_700_000_000_100, LOCAL_EXECUTION_HOST_ID)
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        // 2. Remote SSH focus + host-qualified visit recency
        store.setState({
          activeRepoId: 'repo-ssh',
          activeWorktreeId: sshWt0.id,
          activeWorkspaceKey: worktreeWorkspaceKey(sshWt0.id),
          activeWorkspaceExecutionHostId: 'ssh:target-1',
          activeTabId: 'ts0'
        })
        store.getState().markWorktreeVisited(sshWt0.id, 1_700_000_000_200, 'ssh:target-1')
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        // 2b. Switch back to local (exemption-free oracle proves SSH partition receives zero focus drift).
        store.setState({
          activeRepoId: 'repo-local',
          activeWorktreeId: localWt0.id,
          activeWorkspaceKey: worktreeWorkspaceKey(localWt0.id),
          activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
          activeTabId: 't0'
        })
        store
          .getState()
          .markWorktreeVisited(localWt0.id, 1_700_000_000_300, LOCAL_EXECUTION_HOST_ID)
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        // 3. Keyed activeTabIdByWorktree + activeTabTypeByWorktree update
        const cur = store.getState()
        store.setState({
          activeTabIdByWorktree: linkRecordWrite(
            { ...cur.activeTabIdByWorktree, [localWt1.id]: null },
            cur.activeTabIdByWorktree,
            [localWt1.id]
          ),
          activeTabTypeByWorktree: linkRecordWrite(
            { ...cur.activeTabTypeByWorktree, [localWt1.id]: 'browser' as const },
            cur.activeTabTypeByWorktree,
            [localWt1.id]
          )
        })
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)
        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)

        // 4. Quit snapshot keeps global focus on local only; non-local snapshot nulls required focus slots and omits optional globals.
        const fullState = store.getState()
        const fullPayload: WorkspaceSessionState = {
          ...getDefaultWorkspaceSession(),
          ...buildWorkspaceSessionPatch(fullState, [
            'lastVisitedAtByWorktreeId',
            'browserUrlHistory'
          ]),
          activeRepoId: fullState.activeRepoId,
          activeWorktreeId: fullState.activeWorktreeId,
          activeWorkspaceKey: worktreeWorkspaceKey(localWt0.id),
          activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
          activeTabId: fullState.activeTabId,
          tabsByWorktree: fullState.tabsByWorktree,
          terminalLayoutsByTabId: fullState.terminalLayoutsByTabId
        }
        const { snapshots } = buildWorkspaceSessionHostSnapshots(fullPayload, fullState)
        const localSnap = snapshots.find((s) => !s.hostId)
        const sshSnap = snapshots.find((s) => s.hostId === 'ssh:target-1')
        expect(localSnap?.state.activeWorktreeId).toBe(localWt0.id)
        expect(sshSnap?.state.activeRepoId).toBeNull()
        expect(sshSnap?.state.activeWorktreeId).toBeNull()
        expect(sshSnap?.state.activeTabId).toBeNull()
        expect(sshSnap?.state.activeWorkspaceKey).toBeUndefined()
        expect(sshSnap?.state.activeWorkspaceExecutionHostId).toBeUndefined()
        expect(sshSnap?.state.browserUrlHistory).toBeUndefined()
      } finally {
        unsub()
      }
    } finally {
      if (prevOracle === undefined) {
        delete process.env[LAYOUT_CACHE_ORACLE_ENV]
      } else {
        process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
      }
    }
  })

  it('S2: oracle still fails on a missed empty-object local write while ignoring remote-only empty local containers', () => {
    const prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    try {
      const localRepo = { ...TEST_REPO, id: 'repo-local', executionHostId: 'local' as const }
      const sshRepo = {
        ...TEST_REPO,
        id: 'repo-ssh',
        connectionId: 'target-1',
        executionHostId: 'ssh:target-1' as const
      }
      const localWt = makeWorktree({ id: 'repo-local::/wt-0', repoId: 'repo-local', path: '/wt-0' })
      const sshWt = makeWorktree({
        id: 'repo-ssh::/wt-0',
        repoId: 'repo-ssh',
        path: '/wt-0',
        hostId: 'ssh:target-1'
      })
      const store = createTestStore()
      seedStore(store, {
        repos: [localRepo, sshRepo],
        worktreesByRepo: { 'repo-local': [localWt], 'repo-ssh': [sshWt] },
        activeTabIdByWorktree: {},
        workspaceSessionReady: true,
        hydrationSucceeded: true
      })
      const routing = buildHostSessionRouting(store.getState())
      const ackEmpty = new AcknowledgedWorkspaceSessionEntries()
      // Missed local write when the whole field itself is `{}` must fail the oracle.
      expect(() =>
        verifyKeyedSessionWriteOracle(
          store.getState(),
          ['activeTabIdByWorktree'],
          ackEmpty,
          routing,
          []
        )
      ).toThrow(/renderer-keyed-session-write-parity/)

      // Missed local write that empties a previously non-empty local record must also fail the oracle.
      const ackNonEmpty = new AcknowledgedWorkspaceSessionEntries()
      ackNonEmpty
        .diff(LOCAL_EXECUTION_HOST_ID, {
          activeTabIdByWorktree: { [localWt.id]: 't0' }
        })
        .acknowledge()
      seedStore(store, {
        activeTabIdByWorktree: { [sshWt.id]: 'ts0' }
      })
      const remoteOnlyDiff = ackNonEmpty.diff('ssh:target-1', {
        activeTabIdByWorktree: { [sshWt.id]: 'ts0' }
      })
      expect(() =>
        verifyKeyedSessionWriteOracle(
          store.getState(),
          ['activeTabIdByWorktree'],
          ackNonEmpty,
          routing,
          [['ssh:target-1', remoteOnlyDiff]]
        )
      ).toThrow(/renderer-keyed-session-write-parity/)

      // Remote-only field whose local container was never acknowledged passes when only the remote diff is sent.
      const ackFresh = new AcknowledgedWorkspaceSessionEntries()
      const freshRemoteDiff = ackFresh.diff('ssh:target-1', {
        activeTabIdByWorktree: { [sshWt.id]: 'ts0' }
      })
      expect(() =>
        verifyKeyedSessionWriteOracle(
          store.getState(),
          ['activeTabIdByWorktree'],
          ackFresh,
          routing,
          [['ssh:target-1', freshRemoteDiff]]
        )
      ).not.toThrow()
    } finally {
      if (prevOracle === undefined) {
        delete process.env[LAYOUT_CACHE_ORACLE_ENV]
      } else {
        process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
      }
    }
  })
})
