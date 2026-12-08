// Perf contract (scale-audit Flow 4 — quit): on beforeunload/will-quit, each open window sends a
// whole-partition WindowViewRecord (~2,800 workspaces). Previously windowViewSaveForMain ran a full
// loadWorkspaceLayoutParts + 2x saveWorkspaceLayout + sameJson per window (~458 ms), and
// quitResumeRecordsFor / ptyRecordForPaneKey triggered surfaces() rebuilds (~382 ms), causing a
// 776 ms freeze on quit.
// Narrowing WindowViewRecord against stored must skip full-partition loads when only a few
// workspaces changed (0-2 loads instead of 2,800), match full-recompute oracle output byte-for-byte,
// and ptyRecordForPaneKey must never call ptysForPane / surfaces() when ptysById is empty.

import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import { windowViewRecordOf } from '../../shared/workspace-layout/persistence/window-view-record'
import type * as LayoutLoad from '../../shared/workspace-layout/persistence/workspace-layout-load'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { ptyRecordForPaneKey } from '../runtime/terminal/query/pty-pane-record'
import {
  addTerminal,
  key,
  leaf
} from './terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { windowViewSaveForMain, windowViewSaveForMainWithScope } from './window-save-view'

const work = vi.hoisted(() => ({ loadedWorkspaces: 0 }))

vi.mock('../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock(
  '../../shared/workspace-layout/persistence/workspace-layout-load',
  async (importOriginal) => {
    const actual = await importOriginal<typeof LayoutLoad>()
    return {
      ...actual,
      loadWorkspaceLayoutWithoutReport: (
        ...args: Parameters<typeof actual.loadWorkspaceLayoutWithoutReport>
      ) => {
        const result = actual.loadWorkspaceLayoutWithoutReport(...args)
        work.loadedWorkspaces += Object.keys(result.layout.workspaces).length
        return result
      }
    }
  }
)

function largeFleet(count: number): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {}
  }
  for (let i = 0; i < count; i++) {
    addTerminal(session, key(i), `t${i}`, [leaf(i)])
  }
  return session
}

describe('quit shutdown checkpoint scale contract (windowViewSaveForMain + ptyRecordForPaneKey)', () => {
  it('narrows a 2,000-workspace shutdown WindowViewRecord to only the 2 changed workspaces', () => {
    const stored = largeFleet(2_000)
    // Simulate renderer shutdown capture: 2 panes received fresh scrollback/title, 1,998 unchanged.
    const windowCopy = structuredClone(stored)
    windowCopy.terminalLayoutsByTabId.t4!.buffersByLeafId = { [leaf(4)]: 'shutdown scrollback 4' }
    windowCopy.terminalLayoutsByTabId.t9!.expandedLeafId = leaf(9)
    windowCopy.unifiedTabs![key(9)]![0]!.label = 'updated-title-9'

    const fullView = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, windowCopy, null)
    expect(fullView.workspaces.length).toBe(2_000)

    work.loadedWorkspaces = 0
    const { session, written } = windowViewSaveForMainWithScope(
      stored,
      windowCopy,
      LOCAL_EXECUTION_HOST_ID,
      fullView
    )

    // Before fix: work.loadedWorkspaces === 2,000 per open window (~458 ms).
    // After fix: narrowed to 2 changed workspaces (2 loads; <= 20 even if oracle replays).
    expect(written?.workspaces.size).toBe(2)
    expect(written?.workspaces.has(key(4))).toBe(true)
    expect(written?.workspaces.has(key(9))).toBe(true)
    expect(work.loadedWorkspaces).toBeLessThanOrEqual(20)
    expect(session.terminalLayoutsByTabId.t4?.buffersByLeafId?.[leaf(4)]).toBe(
      'shutdown scrollback 4'
    )
    expect(session.tabsByWorktree[key(9)]?.[0]?.title).toBe('updated-title-9')
    // Untouched workspaces keep exact referential identity
    expect(session.tabsByWorktree[key(100)]).toBe(stored.tabsByWorktree[key(100)])

    // Unchanged full view loads 0 workspaces
    const unchangedView = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, stored, null)
    work.loadedWorkspaces = 0
    const noopResult = windowViewSaveForMain(stored, stored, LOCAL_EXECUTION_HOST_ID, unchangedView)
    expect(work.loadedWorkspaces).toBe(0)
    expect(noopResult.tabsByWorktree).toBe(stored.tabsByWorktree)
  })

  it('ptyRecordForPaneKey skips ptysForPane / surfaces() when ptysById is empty', () => {
    let surfacesLookups = 0
    const result = ptyRecordForPaneKey(`t0:${leaf(0)}`, {
      leaves: new Map(),
      ptys: new Map(),
      leafKey: (t, l) => `${t}::${l}`,
      capturePaneOf: () => {
        surfacesLookups++
        return () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 })
      },
      ptysForPane: () => {
        surfacesLookups++
        return []
      }
    })
    expect(result).toBeNull()
    expect(surfacesLookups).toBe(0)
  })
})
