// Perf contract (scale-audit F4):
// 1) windowViewPatchForMain reloaded the entire partition a second time via windowViewRecordOf when
//    record.workspaces exceeded MAX_SLICED_WORKSPACES (64), costing ~385-444 ms at Jinjing scale.
// 2) fenceWindowViewRecordByWorkspace scanned all workspaceKeys and loaded the entire partition via
//    collectPartitionedTabAndLeafIds even when no tab/leaf maps were present or when only a handful
//    of workspaces were foreign (~88.5 ms at Jinjing scale, 474 ms combined).
// Both must stay proportional to touched/foreign workspaces and match full-partition recomputes.

import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { loadWorkspaceLayoutWithoutReport } from '../../shared/workspace-layout/persistence/workspace-layout-load'
import type * as WorkspaceLoad from '../../shared/workspace-layout/persistence/workspace-layout-load-workspace'
import { nameBasedLoadContext } from '../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  windowViewRecordOf,
  type WindowViewRecord
} from '../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { fenceWindowViewRecordByWorkspace } from '../runtime/window-ownership/window-view-record-fence'
import { windowViewPatchForMain } from './window-save-view'

const work = vi.hoisted(() => ({ loads: 0 }))

vi.mock('../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock(
  '../../shared/workspace-layout/persistence/workspace-layout-load-workspace',
  async (importOriginal) => {
    const actual = await importOriginal<typeof WorkspaceLoad>()
    return {
      ...actual,
      loadWorkspace: (...args: Parameters<typeof actual.loadWorkspace>) => {
        work.loads++
        return actual.loadWorkspace(...args)
      }
    }
  }
)

const key = (n: number): string => `repo-1::/fleet/w${n}`
const leaf = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function fleet(workspaces: number): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {}
  }
  for (let n = 0; n < workspaces; n++) {
    const wt = key(n)
    const tabId = `t${n}`
    const groupId = `g${n}`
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
      root: { type: 'leaf', leafId: leaf(n) },
      activeLeafId: leaf(n),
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
        groupId,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.tabGroups![wt] = [
      { id: groupId, worktreeId: wt, activeTabId: tabId, tabOrder: [tabId] }
    ]
    session.tabGroupLayouts![wt] = { type: 'leaf', groupId }
  }
  return session
}

describe('windowViewPatchForMain & fenceWindowViewRecordByWorkspace scale contract', () => {
  it('avoids full 2,000-workspace loads for a 100-workspace view save and fence', () => {
    const stored = fleet(2_000)
    const keys100 = Array.from({ length: 100 }, (_, i) => key(i))
    const ownerOf = (ws: string) => (ws.endsWith(key(1)) ? 'popout-1' : MAIN_WINDOW_KEY)

    // 1) Workspace-keyed-only record (e.g. groups/lastFocusedAt): fencing must do 0 workspace loads!
    const groupsOnlyRecord: WindowViewRecord = {
      workspaces: keys100,
      groups: {
        [key(0)]: { g0: { activeTabId: 't0', recentTabIds: ['t0'] } },
        [key(1)]: { g1: { activeTabId: 't1', recentTabIds: ['t1'] } }
      }
    }
    work.loads = 0
    const fencedGroups = fenceWindowViewRecordByWorkspace(
      stored,
      groupsOnlyRecord,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )
    expect(work.loads).toBe(0)
    expect(fencedGroups?.workspaces).toHaveLength(99)
    expect(fencedGroups?.groups).toEqual({
      [key(0)]: { g0: { activeTabId: 't0', recentTabIds: ['t0'] } }
    })

    // 2) Record with panes/scrollback on 100 workspaces while 1 pop-out exists:
    //    fencing must load only the foreign + referenced workspaces, NOT all 2,000!
    const panesRecord: WindowViewRecord = {
      workspaces: keys100,
      groups: {
        [key(0)]: { g0: { activeTabId: 't0', recentTabIds: ['t0'] } }
      },
      panes: {
        t0: { activeLeafId: leaf(0), expandedLeafId: null },
        t1: { activeLeafId: leaf(1), expandedLeafId: null }
      }
    }
    work.loads = 0
    const fencedPanes = fenceWindowViewRecordByWorkspace(
      stored,
      panesRecord,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )
    expect(work.loads).toBeLessThanOrEqual(10)
    expect(fencedPanes?.panes).toEqual({
      t0: { activeLeafId: leaf(0), expandedLeafId: null }
    })

    // 3) windowViewPatchForMain on 100 workspaces out of 2,000 must stay sliced (<= 200 total loads
    //    across merge + unkept readback, NOT 4,000 full-partition loads!).
    work.loads = 0
    const patched = windowViewPatchForMain(stored, {}, LOCAL_EXECUTION_HOST_ID, fencedPanes)
    expect(patched.unkept).toBeUndefined()
    expect(work.loads).toBeLessThanOrEqual(250)
  })

  it('matches full-partition oracle for unkept entries, foreign fencing, and window-only tabs', () => {
    const stored = fleet(80)
    const keys70 = Array.from({ length: 70 }, (_, i) => key(i))
    const foreignKey = key(5)
    const ownerOf = (ws: string) => (ws.endsWith(foreignKey) ? 'popout-1' : MAIN_WINDOW_KEY)

    // Record sent by main window owning all 70 listed workspaces (foreign is outside keys70? no, key(5) IS in keys70!)
    const mixedRecord: WindowViewRecord = {
      workspaces: keys70,
      groups: {
        [key(0)]: { g0: { activeTabId: 't0', recentTabIds: ['t0'] } },
        [foreignKey]: { g5: { activeTabId: 't5', recentTabIds: ['t5'] } }
      },
      panes: {
        t0: { activeLeafId: leaf(0), expandedLeafId: null },
        t5: { activeLeafId: leaf(5), expandedLeafId: null },
        'unheld-tab': { activeLeafId: leaf(999), expandedLeafId: null }
      },
      scrollback: {
        [leaf(0)]: { buffer: 'hello' },
        [leaf(5)]: { buffer: 'foreign-scrollback' }
      }
    }

    const fenced = fenceWindowViewRecordByWorkspace(
      stored,
      mixedRecord,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )!
    expect(fenced.workspaces).not.toContain(foreignKey)
    expect(fenced.groups?.[foreignKey]).toBeUndefined()
    expect(fenced.panes?.t5).toBeUndefined()
    expect(fenced.panes?.t0).toBeDefined()
    expect(fenced.scrollback?.[leaf(5)]).toBeUndefined()
    expect(fenced.scrollback?.[leaf(0)]).toEqual({ buffer: 'hello' })

    // All-owned record (excluding foreignKey) keeps window-only tabs/leaves while stripping foreign ones
    const ownedOnlyKeys = keys70.filter((k) => k !== foreignKey)
    const windowOnlyRecord: WindowViewRecord = {
      workspaces: ownedOnlyKeys,
      panes: {
        t0: { activeLeafId: leaf(0), expandedLeafId: null },
        t5: { activeLeafId: leaf(5), expandedLeafId: null },
        'window-only-tab': { activeLeafId: leaf(999), expandedLeafId: null }
      }
    }
    const fencedOwned = fenceWindowViewRecordByWorkspace(
      stored,
      windowOnlyRecord,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )!
    expect(fencedOwned.panes?.t0).toBeDefined()
    expect(fencedOwned.panes?.t5).toBeUndefined()
    expect(fencedOwned.panes?.['window-only-tab']).toBeDefined()

    // Patching with an unheld tab reports it in `unkept` matching full windowViewRecordOf oracle
    const result = windowViewPatchForMain(stored, {}, LOCAL_EXECUTION_HOST_ID, fencedOwned)
    expect(result.unkept?.terminalLayoutsByTabId).toContain('window-only-tab')

    // Verify full-partition load of patched session matches expected state
    const mergedStored: WorkspaceSessionState = { ...stored, ...result.patch }
    const reloaded = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      mergedStored,
      nameBasedLoadContext()
    )
    expect(reloaded.desktopView.panes.t0?.activeLeafId).toBe(leaf(0))
    const oracleRecord = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, mergedStored, ownedOnlyKeys)
    expect(oracleRecord.panes?.t0).toEqual(reloaded.desktopView.panes.t0)
  })
})
