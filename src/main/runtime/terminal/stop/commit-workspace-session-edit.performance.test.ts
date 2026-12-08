// Perf contract (scale-audit F3): under ORCA_LAYOUT_OWNER_IS_MAIN, resuming sleeping agents calls
// claimSleepRecordForPane & markResumedRecordLive -> commitWorkspaceSessionEdit. Previously each
// call ran cloneWorkspaceSessionState (structuredClone) twice (~342-484 ms per agent) and replaced
// every object reference across all ~18,000 split parts, forcing WorkspaceSessionSaveBaseline to
// rewrite the entire 15 MB partition per agent (~40s / 1.5 GB in a 100-agent resume wave).
// Main-owned edits must never deep-clone the partition, must preserve untouched split-part refs
// (<= 2 SQLite baseline ops per pane resume), and must match full-clone behavior on success and rollback.

import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { WorkspaceSessionSaveBaseline } from '../../../persistence/loading-store/profile-writing/workspace-session-save-baseline'
import type * as SessionOwnerFields from '../../../persistence/restoring-sessions/session-owner-fields'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  claimSleepRecordForPane,
  markResumedRecordLive
} from '../../session-lifecycle/projection/sleep-record-pane-claim'
import { commitWorkspaceSessionEditOnStore } from './commit-workspace-session-edit'

const work = vi.hoisted(() => ({ clones: 0, fullSets: 0, patches: 0 }))

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock('../../../persistence/restoring-sessions/session-owner-fields', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionOwnerFields>()
  return {
    ...actual,
    cloneWorkspaceSessionState: (...args: Parameters<typeof actual.cloneWorkspaceSessionState>) => {
      work.clones++
      return actual.cloneWorkspaceSessionState(...args)
    }
  }
})

const key = (n: number): string => `repo-1::/fleet/w${n}`
const leaf = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function fleetWithSleepingAgents(workspaces: number): {
  session: WorkspaceSessionState
  record0: SleepingAgentSessionRecord
  record1: SleepingAgentSessionRecord
} {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    sleepingAgentSessionsByPaneKey: {}
  }
  for (let n = 0; n < workspaces; n++) {
    const wt = key(n)
    const tabId = `t${n}`
    const leafId = leaf(n)
    session.tabsByWorktree[wt] = [
      {
        id: tabId,
        ptyId: null,
        worktreeId: wt,
        title: `Terminal ${n}`,
        defaultTitle: `Terminal ${n}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null
    }
    session.unifiedTabs![wt] = [
      {
        id: tabId,
        entityId: tabId,
        worktreeId: wt,
        contentType: 'terminal',
        label: `Terminal ${n}`,
        customLabel: null,
        color: null,
        groupId: `g${n}`,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.tabGroups![wt] = [
      { id: `g${n}`, worktreeId: wt, activeTabId: tabId, tabOrder: [tabId] }
    ]
    session.tabGroupLayouts![wt] = { type: 'leaf', groupId: `g${n}` }
    if (n < 50) {
      const paneKey = `${tabId}:${leafId}`
      session.sleepingAgentSessionsByPaneKey![paneKey] = {
        paneKey,
        tabId,
        worktreeId: wt,
        agent: 'claude',
        providerSession: { key: 'session_id', id: `sess-${n}` },
        prompt: `work-${n}`,
        state: n === 0 ? 'working' : 'done',
        capturedAt: 1000 + n,
        updatedAt: 1000 + n,
        origin: 'worktree-sleep',
        ...(n === 0 ? {} : { restoreOnTabOpenOnly: true })
      }
    }
  }
  const pane0 = `t0:${leaf(0)}`
  const pane1 = `t1:${leaf(1)}`
  return {
    session,
    record0: session.sleepingAgentSessionsByPaneKey![pane0]!,
    record1: session.sleepingAgentSessionsByPaneKey![pane1]!
  }
}

function createHarness(initial: WorkspaceSessionState, options?: { failMutation?: boolean }) {
  let stored = initial
  let pendingRollback: (() => void) | undefined
  const store: Partial<RuntimeStore> = {
    getWorkspaceSession: () => stored,
    setWorkspaceSession: (next) => {
      work.fullSets++
      stored = next
    },
    patchWorkspaceSession: (patch) => {
      work.patches++
      stored = { ...stored, ...patch }
    },
    runDurableMutation: async (mutate) => {
      const result = mutate()
      if (options?.failMutation && result.persist !== false) {
        pendingRollback = result.rollback
        throw new Error('simulated_disk_failure')
      }
      return result.value
    }
  }
  const commit = (
    edit: (session: WorkspaceSessionState) => WorkspaceSessionState | Error | null
  ): Promise<void> => commitWorkspaceSessionEditOnStore(() => store, LOCAL_EXECUTION_HOST_ID, edit)

  return {
    commit,
    getStored: () => stored,
    setStored: (next: WorkspaceSessionState) => {
      stored = next
    },
    runRollback: () => pendingRollback?.()
  }
}

describe('commitWorkspaceSessionEdit scale contract (sleeping agent resume)', () => {
  it('avoids structuredClone and full 2,000-workspace SQLite rewrite on claim + markResumedRecordLive', async () => {
    const { session, record0, record1 } = fleetWithSleepingAgents(2_000)
    const baseline = new WorkspaceSessionSaveBaseline()
    const seed = baseline.capture('workspaceSession', session, 'whole')
    baseline.acknowledge([seed.candidate])

    const harness = createHarness(session)
    work.clones = 0
    work.fullSets = 0
    work.patches = 0

    const claimed = await claimSleepRecordForPane(harness.commit, record0)
    expect(claimed).toBe(true)

    const afterClaim = harness.getStored()
    expect(afterClaim.tabsByWorktree).toBe(session.tabsByWorktree)
    expect(afterClaim.terminalLayoutsByTabId).toBe(session.terminalLayoutsByTabId)
    expect(afterClaim.sleepingAgentSessionsByPaneKey?.[record0.paneKey]?.restoreOnTabOpenOnly).toBe(
      true
    )

    const claimDiff = baseline.capture('workspaceSession', afterClaim, 'patch')
    // Before fix: >4,000 SQLite ops (every split part cloned); after fix: 1 op (only sleepingAgentSessionsByPaneKey entry)!
    expect(claimDiff.patch?.operations.length ?? 0).toBeLessThanOrEqual(2)
    baseline.acknowledge([claimDiff.candidate])

    await markResumedRecordLive(harness.commit, record1.paneKey, record1)
    const afterLive = harness.getStored()
    expect(afterLive.sleepingAgentSessionsByPaneKey?.[record1.paneKey]?.origin).toBe('live')

    const liveDiff = baseline.capture('workspaceSession', afterLive, 'patch')
    expect(liveDiff.patch?.operations.length ?? 0).toBeLessThanOrEqual(2)

    expect(work.clones).toBe(0)
    expect(work.fullSets).toBe(0)
    expect(work.patches).toBe(2)
  })

  it('rolls back failed writes cleanly while preserving concurrent edits to other panes', async () => {
    const { session, record1 } = fleetWithSleepingAgents(20)
    const harness = createHarness(session, { failMutation: true })

    await expect(markResumedRecordLive(harness.commit, record1.paneKey, record1)).rejects.toThrow(
      'simulated_disk_failure'
    )

    // Simulate a concurrent edit to another workspace's record before rollback executes
    const concurrentRecord: SleepingAgentSessionRecord = {
      ...record1,
      paneKey: 'concurrent:leaf',
      tabId: 'concurrent',
      worktreeId: key(9)
    }
    harness.setStored({
      ...harness.getStored(),
      sleepingAgentSessionsByPaneKey: {
        ...harness.getStored().sleepingAgentSessionsByPaneKey,
        'concurrent:leaf': concurrentRecord
      }
    })

    harness.runRollback()
    const restored = harness.getStored()
    expect(restored.sleepingAgentSessionsByPaneKey?.[record1.paneKey]?.origin).toBe(
      'worktree-sleep'
    )
    expect(restored.sleepingAgentSessionsByPaneKey?.['concurrent:leaf']).toEqual(concurrentRecord)
    expect(restored.tabsByWorktree).toBe(session.tabsByWorktree)
  })
})
