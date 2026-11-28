// A window's entries patch merged over only its workspaces must store exactly what the whole-partition merge stores.

import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  applyWorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatch
} from '../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import type * as SliceLoad from './terminal-topology/pane-admission/pane-admission-slice-load'
import {
  addTerminal,
  fleet,
  key,
  leaf
} from './terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { isLayoutField, windowViewPatchForMain } from './window-save-view'
import { windowPatchScope } from './window-session-written-workspaces'
import type { TouchedSessionRecords } from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'

const layoutTouched = (touched: TouchedSessionRecords | null) =>
  [...(touched ?? [])].filter(([field]) => isLayoutField(field))

const slices = vi.hoisted(() => ({ loaded: 0 }))

vi.mock('./terminal-topology/pane-admission/pane-admission-slice-load', async (importOriginal) => {
  const actual = await importOriginal<typeof SliceLoad>()
  return {
    ...actual,
    loadTiedSlice: (...args: Parameters<typeof actual.loadTiedSlice>) => {
      const load = actual.loadTiedSlice(...args)
      slices.loaded += load ? 1 : 0
      return load
    }
  }
})

type Edit = (window: WorkspaceSessionState) => void

/** The window's copy after `edit`, sent as entries of the keys it changed. */
function entriesOf(stored: WorkspaceSessionState, edit: Edit): WorkspaceSessionEntriesPatch {
  const window = structuredClone(stored)
  edit(window)
  const entries: WorkspaceSessionEntriesPatch['entries'] = {}
  const was: Record<string, unknown> = stored
  const is: Record<string, unknown> = window
  for (const field of Object.keys(is)) {
    const [before, after] = [was[field], is[field]] as [unknown, unknown]
    if (JSON.stringify(before) === JSON.stringify(after)) {
      continue
    }
    const record = (value: unknown): Record<string, unknown> =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {}
    const [from, to] = [record(before), record(after)]
    const set = Object.fromEntries(
      Object.keys(to)
        .filter((k) => JSON.stringify(from[k]) !== JSON.stringify(to[k]))
        .map((k) => [k, to[k]])
    )
    const remove = Object.keys(from).filter((k) => !Object.hasOwn(to, k))
    Object.assign(entries, { [field]: { set, remove } })
  }
  return { fields: {}, entries }
}

const CASES: [string, (session: WorkspaceSessionState) => Edit][] = [
  [
    'a renamed row and a moved selection',
    () => (w) => {
      w.tabsByWorktree[key(3)]![0]!.title = 'renamed'
      w.terminalLayoutsByTabId.t3!.activeLeafId = leaf(3)
      w.tabGroups![key(3)]![0]!.activeTabId = 'orphan'
    }
  ],
  [
    'a tab only the window drew',
    () => (w) => addTerminal(w, key(4), 'window-only', [leaf(700)], { groupId: 'group-t4' })
  ],
  [
    'a tab the window dropped',
    () => (w) => {
      w.unifiedTabs![key(5)] = []
      w.tabGroups![key(5)] = []
    }
  ],
  [
    'a row another workspace also lists',
    () => (w) => {
      w.tabsByWorktree[key(22)]![0]!.title = 'shared'
    }
  ],
  [
    'a workspace sharing a pane id',
    () => (w) => {
      w.tabsByWorktree[key(21)]![0]!.title = 'reminted'
    }
  ],
  [
    'a pane layout of a split row',
    () => (w) => {
      w.terminalLayoutsByTabId.t22!.activeLeafId = leaf(122)
    }
  ],
  [
    'a visit to a workspace with no rows',
    (s) => {
      s.unifiedTabs![key(41)] = []
      return (w) => {
        w.lastVisitedAtByWorktreeId = { ...w.lastVisitedAtByWorktreeId, [key(41)]: 5 }
        w.tabsByWorktree[key(3)]![0]!.title = 'visited'
      }
    }
  ],
  [
    'an active group change',
    () => (w) => {
      w.activeGroupIdByWorktree = { ...w.activeGroupIdByWorktree, [key(6)]: 'group-t6' }
      w.tabsByWorktree[key(7)]![0]!.title = 'grouped'
    }
  ]
]

describe('a window entries patch on a main-owned layout', () => {
  it.each(CASES)('merges %s over a slice as the whole merge does', (_case, editOf) => {
    const stored = fleet()
    const edit = editOf(stored)
    const entries = entriesOf(stored, edit)
    const patch = applyWorkspaceSessionEntriesPatch(stored, entries)
    expect(Object.keys(patch).length).toBeGreaterThan(0)

    const whole = windowViewPatchForMain(stored, patch, LOCAL_EXECUTION_HOST_ID)
    slices.loaded = 0
    const sliced = windowViewPatchForMain(
      stored,
      patch,
      LOCAL_EXECUTION_HOST_ID,
      undefined,
      windowPatchScope(stored, patch, entries)
    )

    expect(slices.loaded).toBe(2)
    expect(sliced.patch).toEqual(whole.patch)
    // Only layout fields' written keys are read (windowWrittenWorkspaces).
    expect(layoutTouched(sliced.touched)).toEqual(layoutTouched(whole.touched))
  })
})
