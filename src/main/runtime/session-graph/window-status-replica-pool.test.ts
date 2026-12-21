import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { MobileSessionSnapshotsByWorktree } from '../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { MainRowStatusMembersCollector } from './main-row-status-members'
import type { RendererStatusMember } from './renderer-status-replica'
import { WindowStatusReplicaPool } from './window-status-replica-pool'

const member: RendererStatusMember = {
  paneKey: 'tab:leaf',
  leafId: 'leaf',
  rendererPtyId: 'pty',
  worktreeId: 'workspace',
  statusSuppressionTitle: ''
}
const row = (prompt: string): AgentStatusEntry => ({
  paneKey: 'tab:leaf',
  state: 'working',
  prompt,
  stateStartedAt: 10,
  updatedAt: 20,
  stateHistory: []
})

describe('WindowStatusReplicaPool merged lookup', () => {
  it('shows the most recently reported active row when several windows hold the pane', () => {
    const pool = new WindowStatusReplicaPool()
    const seq = new Map<number, number>()
    const report = (windowId: number, prompt: string | null) => {
      const next = (seq.get(windowId) ?? 0) + 1
      seq.set(windowId, next)
      pool.apply(windowId, {
        type: 'snapshot',
        epoch: 'renderer',
        seq: next,
        rows: prompt === null ? [] : [{ ...member, row: row(prompt) }]
      })
    }
    for (const windowId of [1, 2, 3]) {
      pool.reconcileGraph(
        windowId,
        'renderer',
        new Map([['tab:leaf', member]]),
        new Set(['workspace'])
      )
    }
    report(1, 'one')
    report(2, 'two')
    report(3, 'three')
    expect(pool.get('tab:leaf')?.row?.prompt).toBe('three')
    report(1, 'one again')
    expect(pool.get('tab:leaf')?.row?.prompt).toBe('one again')
    report(1, null)
    expect(pool.get('tab:leaf')?.row?.prompt).toBe('three')
    pool.dropWindow(3)
    expect(pool.get('tab:leaf')?.row?.prompt).toBe('two')
    report(2, null)
    expect(pool.get('tab:leaf')?.row).toBeUndefined()
  })
})

function makeTerminalSnapshot(
  worktreeId: string,
  tabId: string,
  leafId: string,
  ptyId: string
): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree: worktreeId,
    snapshotVersion: 1,
    publicationEpoch: 'epoch-1',
    activeGroupId: 'g1',
    activeTabId: tabId,
    activeTabType: 'terminal',
    tabs: [
      {
        id: `${tabId}:${leafId}`,
        parentTabId: tabId,
        leafId,
        type: 'terminal',
        title: 'Shell',
        isActive: true,
        ptyId,
        parentLayout: {
          root: { type: 'leaf', leafId },
          activeLeafId: leafId,
          expandedLeafId: null,
          ptyIdsByLeafId: { [leafId]: ptyId }
        }
      }
    ]
  }
}

describe('MainRowStatusMembersCollector ownership pruning', () => {
  it('forgets unowned workspaces so re-owning the same snapshot reconciles and emits members again', () => {
    const snapshots = new MobileSessionSnapshotsByWorktree()
    const leafA = '11111111-1111-4111-8111-111111111111'
    const leafB = '22222222-2222-4222-8222-222222222222'
    snapshots.set('ws-a', makeTerminalSnapshot('ws-a', 'tab-a', leafA, 'pty-a'))
    snapshots.set('ws-b', makeTerminalSnapshot('ws-b', 'tab-b', leafB, 'pty-b'))

    const collector = new MainRowStatusMembersCollector()
    const runCollect = (owned: ReadonlySet<string>) => {
      const members = new Map<string, RendererStatusMember>()
      const reconciled = new Set<string>()
      const retained = new Set<string>()
      collector.collect(
        {
          owned,
          snapshots,
          tabs: new Map(),
          leaves: new Map(),
          getLeafKey: (tabId, leafId) => `${tabId}::${leafId}`
        },
        members,
        reconciled,
        retained,
        new Map(),
        new Set()
      )
      return { members, reconciled }
    }

    const first = runCollect(new Set(['ws-a', 'ws-b']))
    expect([...first.reconciled].sort()).toEqual(['ws-a', 'ws-b'])
    expect(first.members.has(`tab-b:${leafB}`)).toBe(true)

    // Unown ws-b, then re-own it with the identical snapshot object: it must reconcile again.
    runCollect(new Set(['ws-a']))
    const reowned = runCollect(new Set(['ws-a', 'ws-b']))
    expect([...reowned.reconciled]).toEqual(['ws-b'])
    expect(reowned.members.has(`tab-b:${leafB}`)).toBe(true)

    // Clear all ownership, then re-own ws-a with the identical snapshot object: it must reconcile again.
    runCollect(new Set())
    const afterEmpty = runCollect(new Set(['ws-a']))
    expect([...afterEmpty.reconciled]).toEqual(['ws-a'])
    expect(afterEmpty.members.has(`tab-a:${leafA}`)).toBe(true)
  })
})
