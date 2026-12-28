import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { UNCACHED_LINKED_PR_STATE } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { WorktreeDurableLifecycleSnapshot } from '#shared/worktree/row-display/worktree-work-state'
import {
  installWorktreeLifecycleSync,
  parseWorktreeLifecycleSnapshot,
  refreshWorktreeLifecycle,
  resetWorktreeLifecycleHost
} from '@/runtime/agent-orchestration/worktree-lifecycle-sync'
import * as runtimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { advanceRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { selectWorktreeCompletedState } from './use-worktree-activity-status'
import type { AppState } from '@/store/types'

const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'
const FIXED_NOW = Date.parse('2026-01-01T12:00:00.000Z')

function makeEntry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'done',
    prompt: 'Do task',
    updatedAt: FIXED_NOW - 1_000,
    stateStartedAt: FIXED_NOW - 5_000,
    paneKey: `tab-1:${LEAF_1}`,
    tabId: 'tab-1',
    worktreeId: 'repo-1::/ws/wt-1',
    stateHistory: [],
    ...overrides
  }
}

function makeAppState(
  entries: readonly AgentStatusEntry[],
  durableWorktreeLifecycleByHost: Record<string, WorktreeDurableLifecycleSnapshot> = {}
): AppState {
  const map = new Map<string, AgentStatusEntry>()
  for (const entry of entries) {
    map.set(entry.paneKey, entry)
  }
  const projection = new AgentStatusProjection()
  const agentStatusByPaneKey = new AcceptedAgentStatuses(map, projection)
  const initial = useAppStore.getInitialState()
  const base: AppState = {
    ...initial,
    agentStatusByPaneKey,
    durableWorktreeLifecycleByHost,
    tabsByWorktree:
      entries.length > 0
        ? {
            'repo-1::/ws/wt-1': [
              {
                id: 'tab-1',
                ptyId: 'pty-1',
                worktreeId: 'repo-1::/ws/wt-1',
                title: 'codex',
                customTitle: null,
                color: null,
                sortOrder: 0,
                createdAt: 0
              }
            ]
          }
        : {},
    ptyIdsByTabId: entries.length > 0 ? { 'tab-1': ['pty-1'] } : {}
  }

  const prepared = projection.prepare(
    base,
    entries.map((entry) => ({ paneKey: entry.paneKey, previous: undefined, current: entry })),
    [],
    true
  )
  prepared.commit()
  return base
}

describe('sidebar completed-worktree projection', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('marks a quiet child worktree with a settled completed worker as completed, while keeping open-PR, main, and idle worktrees parked', () => {
    const completedState = makeAppState([
      makeEntry({
        state: 'done',
        orchestration: { taskId: 'task_1', dispatchId: 'ctx_1', dispatchStatus: 'completed' }
      })
    ])

    expect(
      selectWorktreeCompletedState(completedState, 'repo-1::/ws/wt-1', {
        isMainWorktree: false,
        linkedPrState: 'merged'
      })
    ).toBe(true)

    expect(
      selectWorktreeCompletedState(completedState, 'repo-1::/ws/wt-1', {
        isMainWorktree: false,
        linkedPrState: 'open'
      })
    ).toBe(false)

    // R2-M5: Uncached explicit PR placeholder ('unknown') parks the sidebar completed mark like `worktree ps`.
    expect(
      selectWorktreeCompletedState(completedState, 'repo-1::/ws/wt-1', {
        isMainWorktree: false,
        linkedPrState: UNCACHED_LINKED_PR_STATE
      })
    ).toBe(false)

    expect(
      selectWorktreeCompletedState(completedState, 'repo-1::/ws/wt-1', {
        isMainWorktree: true,
        linkedPrState: null
      })
    ).toBe(false)

    // Folder-project sessions (`repo::/path::workspace:<uuid>`, workspaceKind unset) are excluded from completed state.
    const folderSessionId =
      'repo-folder::/ws/folder-proj::workspace:11111111-1111-4111-8111-111111111111'
    const folderSessionState = makeAppState([], {
      local: {
        entries: {
          [composeWorktreeHostIdentity('local', folderSessionId)]: {
            state: 'completed',
            completionReason: 'worker_done'
          }
        }
      }
    })
    expect(
      selectWorktreeCompletedState(folderSessionState, folderSessionId, {
        hostId: 'local',
        isMainWorktree: false
      })
    ).toBe(false)

    const idleState = makeAppState([makeEntry({ state: 'done', orchestration: undefined })])
    expect(
      selectWorktreeCompletedState(idleState, 'repo-1::/ws/wt-1', {
        isMainWorktree: false,
        linkedPrState: null
      })
    ).toBe(false)

    const unsettledState = makeAppState([
      makeEntry({
        paneKey: `tab-1:${LEAF_1}`,
        state: 'done',
        orchestration: { taskId: 'task_1', dispatchId: 'ctx_1', dispatchStatus: 'completed' }
      }),
      makeEntry({
        paneKey: `tab-1:${LEAF_2}`,
        state: 'done',
        orchestration: { taskId: 'task_2', dispatchId: 'ctx_2', dispatchStatus: 'dispatched' }
      })
    ])
    expect(
      selectWorktreeCompletedState(unsettledState, 'repo-1::/ws/wt-1', {
        isMainWorktree: false,
        linkedPrState: null
      })
    ).toBe(false)

    // S3: An idle pane with dispatchStatus failed/circuit_broken alongside a completed worker vetoes sidebar completion like worktree ps.
    for (const failedStatus of ['failed', 'circuit_broken'] as const) {
      const mixedFailedState = makeAppState([
        makeEntry({
          paneKey: `tab-1:${LEAF_1}`,
          state: 'done',
          orchestration: { taskId: 'task_1', dispatchId: 'ctx_1', dispatchStatus: 'completed' }
        }),
        makeEntry({
          paneKey: `tab-1:${LEAF_2}`,
          state: 'done',
          orchestration: { taskId: 'task_2', dispatchId: 'ctx_2', dispatchStatus: failedStatus }
        })
      ])
      expect(selectWorktreeCompletedState(mixedFailedState, 'repo-1::/ws/wt-1')).toBe(false)
      expect(
        selectWorktreeCompletedState(mixedFailedState, 'repo-1::/ws/wt-1', { hostId: 'local' })
      ).toBe(false)
    }
  })

  it('survives closing the last worker pane, supports Done-only items, enforces open-item vetoes, creation boundaries, fail-closed snapshots, and host isolation', () => {
    const worktreeId = 'repo-1::/ws/wt-1'
    const localIdentity = composeWorktreeHostIdentity('local', worktreeId)

    // M7: Closing the last worker pane retains durable completion (both worker_done and linked_item_done).
    const closedWorkerState = makeAppState([], {
      local: {
        entries: {
          [localIdentity]: { state: 'completed', completionReason: 'worker_done', createdAt: 1000 }
        }
      }
    })
    expect(
      selectWorktreeCompletedState(closedWorkerState, worktreeId, {
        hostId: 'local',
        createdAt: 1000
      })
    ).toBe(true)

    // M1: SSH twin at the same repo::path does NOT inherit local durable completion.
    expect(
      selectWorktreeCompletedState(closedWorkerState, worktreeId, {
        hostId: 'ssh:box-1',
        createdAt: 1000
      })
    ).toBe(false)

    // M5: Recreated checkout with newer createdAt ignores stale durable completion.
    expect(
      selectWorktreeCompletedState(closedWorkerState, worktreeId, {
        hostId: 'local',
        createdAt: 2000
      })
    ).toBe(false)

    // M7: Done-only linked bot item completes the worktree with zero worker panes.
    const doneItemOnlyState = makeAppState([], {
      local: {
        entries: {
          [localIdentity]: { state: 'completed', completionReason: 'linked_item_done' }
        }
      }
    })
    expect(selectWorktreeCompletedState(doneItemOnlyState, worktreeId, { hostId: 'local' })).toBe(
      true
    )

    // M7: Durable open-item veto overrides even a live completed worker pane.
    const vetoedLiveState = makeAppState(
      [
        makeEntry({
          state: 'done',
          orchestration: { taskId: 'task_1', dispatchId: 'ctx_1', dispatchStatus: 'completed' }
        })
      ],
      {
        local: {
          entries: {
            [localIdentity]: { state: 'vetoed' }
          }
        }
      }
    )
    expect(selectWorktreeCompletedState(vetoedLiveState, worktreeId, { hostId: 'local' })).toBe(
      false
    )

    // M6: Unavailable host snapshot fails closed even when a live pane claims completed.
    const unavailableState = makeAppState(
      [
        makeEntry({
          state: 'done',
          orchestration: { taskId: 'task_1', dispatchId: 'ctx_1', dispatchStatus: 'completed' }
        })
      ],
      { local: { entries: {}, unavailable: true } }
    )
    expect(selectWorktreeCompletedState(unavailableState, worktreeId, { hostId: 'local' })).toBe(
      false
    )

    // M1 + M7: Paired runtime server snapshot re-keys `local|<id>` to `runtime:env-1|<id>`.
    const parsedRemote = parseWorktreeLifecycleSnapshot(
      {
        entries: {
          [localIdentity]: { state: 'completed', completionReason: 'worker_done' }
        }
      },
      'runtime:env-1'
    )
    expect(parsedRemote).not.toBeNull()
    const remoteState = makeAppState([], { 'runtime:env-1': parsedRemote! })
    expect(selectWorktreeCompletedState(remoteState, worktreeId, { hostId: 'runtime:env-1' })).toBe(
      true
    )
    expect(selectWorktreeCompletedState(remoteState, worktreeId, { hostId: 'local' })).toBe(false)

    // R2-M4: Mismatched checkout instanceId ignores stale durable completion even without createdAt.
    const instancedState = makeAppState([], {
      local: {
        entries: {
          [localIdentity]: {
            state: 'completed',
            completionReason: 'worker_done',
            instanceId: 'inst-old'
          }
        }
      }
    })
    expect(
      selectWorktreeCompletedState(instancedState, worktreeId, {
        hostId: 'local',
        instanceId: 'inst-new'
      })
    ).toBe(false)
    expect(
      selectWorktreeCompletedState(instancedState, worktreeId, {
        hostId: 'local',
        instanceId: 'inst-old'
      })
    ).toBe(true)

    // R2-M7: Oversized snapshots (>2,000 entries) fail closed instead of silently dropping vetoes.
    const oversizedEntries: Record<string, { state: 'completed' | 'vetoed' }> = {}
    for (let i = 0; i < 2_001; i += 1) {
      oversizedEntries[composeWorktreeHostIdentity('local', `repo-1::/ws/wt-${i}`)] = {
        state: i === 2_000 ? 'vetoed' : 'completed'
      }
    }
    const parsedOversized = parseWorktreeLifecycleSnapshot({ entries: oversizedEntries }, 'local')
    expect(parsedOversized).toEqual({ entries: {}, unavailable: true })
    const failClosedOversizedState = makeAppState(
      [
        makeEntry({
          state: 'done',
          orchestration: { taskId: 'task_1', dispatchId: 'ctx_1', dispatchStatus: 'completed' }
        })
      ],
      { local: parsedOversized! }
    )
    expect(
      selectWorktreeCompletedState(failClosedOversizedState, worktreeId, { hostId: 'local' })
    ).toBe(false)

    // Synthetic idle subagent rows carry orchestration metadata without dispatchStatus and must not suppress parent completion.
    const completedWithIdleSubagentState = makeAppState([
      makeEntry({
        state: 'done',
        orchestration: { taskId: 'task_1', dispatchId: 'ctx_1', dispatchStatus: 'completed' },
        children: [
          {
            id: 'child:sub-1',
            kind: 'agent',
            name: 'Explore',
            state: 'idle',
            membership: 'live',
            firstObservedAt: FIXED_NOW - 3_000,
            observedAt: FIXED_NOW - 1_000,
            stoppable: false,
            invocation: { invocationId: 'inv-1', generation: 1 }
          }
        ]
      })
    ])
    expect(
      selectWorktreeCompletedState(completedWithIdleSubagentState, worktreeId, { hostId: 'local' })
    ).toBe(true)
  })

  it('fences late success and late method_not_found responses across paired-server replacement under the same environmentId', async () => {
    vi.useRealTimers()
    vi.stubGlobal('window', new EventTarget())
    const envId = 'env-replace-race'
    const hostId = `runtime:${envId}` as const
    const worktreeId = 'repo-1::/ws/wt-1'
    const localIdentity = composeWorktreeHostIdentity('local', worktreeId)

    type Deferred = {
      resolve: (value: unknown) => void
      reject: (error: unknown) => void
    }
    const pending: Deferred[] = []
    const rpcSpy = vi.spyOn(runtimeRpcCall, 'callRuntimeRpc').mockImplementation(
      (target) =>
        new Promise((resolve, reject) => {
          if (target.kind === 'local') {
            resolve({ entries: {} })
            return
          }
          pending.push({ resolve, reject })
        })
    )
    const snapshots = new Map<string, WorktreeDurableLifecycleSnapshot | null>()
    const uninstall = installWorktreeLifecycleSync({
      getState: () => ({
        removedRuntimeEnvironmentIds: new Set<string>(),
        setDurableWorktreeLifecycle: (host, snapshot) => {
          snapshots.set(host, snapshot)
        }
      })
    })
    try {
      // 1. Late success from retired server must not repopulate cleared snapshot after replacement.
      refreshWorktreeLifecycle(hostId)
      expect(pending).toHaveLength(1)
      resetWorktreeLifecycleHost(hostId)
      snapshots.set(hostId, null)
      pending[0]!.resolve({
        entries: { [localIdentity]: { state: 'completed', completionReason: 'worker_done' } }
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(snapshots.get(hostId)).toBeNull()

      // 2. Late method_not_found from an earlier generation must not poison or block replacement generation.
      refreshWorktreeLifecycle(hostId)
      expect(pending).toHaveLength(2)
      advanceRuntimeEnvironmentConnectionGeneration(envId)
      refreshWorktreeLifecycle(hostId)
      expect(pending).toHaveLength(3)

      pending[1]!.reject(
        new RuntimeRpcCallError({
          id: 'rpc-1',
          ok: false,
          error: { code: 'method_not_found', message: 'Not found' }
        })
      )
      await Promise.resolve()
      await Promise.resolve()

      pending[2]!.resolve({
        entries: { [localIdentity]: { state: 'completed', completionReason: 'linked_item_done' } }
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(snapshots.get(hostId)).toEqual({
        entries: {
          [composeWorktreeHostIdentity(hostId, worktreeId)]: {
            state: 'completed',
            completionReason: 'linked_item_done'
          }
        }
      })

      // 3. M5: Transient RPC error or invalid reply on current generation clears stale completed state (fail closed) until next refresh succeeds.
      refreshWorktreeLifecycle(hostId)
      expect(pending).toHaveLength(4)
      pending[3]!.reject(new Error('network timeout'))
      await Promise.resolve()
      await Promise.resolve()
      expect(snapshots.get(hostId)).toEqual({ entries: {}, unavailable: true })

      refreshWorktreeLifecycle(hostId)
      expect(pending).toHaveLength(5)
      pending[4]!.resolve('invalid-payload')
      await Promise.resolve()
      await Promise.resolve()
      expect(snapshots.get(hostId)).toEqual({ entries: {}, unavailable: true })

      // 4. Caching method_not_found clears a prior transient unavailable snapshot instead of leaving it stuck.
      refreshWorktreeLifecycle(hostId)
      expect(pending).toHaveLength(6)
      pending[5]!.reject(
        new RuntimeRpcCallError({
          id: 'rpc-6',
          ok: false,
          error: { code: 'method_not_found', message: 'Not found' }
        })
      )
      await Promise.resolve()
      await Promise.resolve()
      expect(snapshots.get(hostId)).toBeNull()
    } finally {
      uninstall()
      rpcSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})
