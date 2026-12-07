// A window's debounced saves send only the fields that changed. On a main-owned layout each one becomes a view record,
// and main must keep every view fact the save did not change, and every one it did.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  viewRecordWorkspacesOf,
  windowViewRecordOf,
  type WindowViewRecord
} from '../../../../../shared/workspace-layout/persistence/window-view-record'
import { PartitionSaveIndex } from './partition-save-index'
import { buildWindowViewRecordFromCopy } from './window-view-record-from-copy'
import {
  GIT_KEY,
  leaf as sessionLeaf
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-session.test-fixture'
import { localDesktopSession } from '../../../../../shared/workspace-layout/persistence/workspace-layout-profile.test-fixture'
import { applyWorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import {
  canKeyedEntriesWithMainOwnedView,
  entriesWithMainOwnedView,
  forgetWindowLayoutCopies,
  keyedEntriesWithMainOwnedView,
  patchWithMainOwnedView,
  settleWindowLayoutCopies,
  withMainOwnedView
} from './main-owned-session-saves'
import { patchHostSlice } from './workspace-session-host-entries-write'
import {
  fleet,
  key,
  leaf
} from '../../../../../main/persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { windowViewPatchForMain } from '../../../../../main/persistence/window-save-view'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const host = LOCAL_EXECUTION_HOST_ID

/** One window saving to main: the window's diff against what main acknowledged, then main's handler. */
class SaveRig {
  stored: WorkspaceSessionState
  window: WorkspaceSessionState
  private readonly acknowledged = new AcknowledgedWorkspaceSessionEntries()
  /** The view record the last save sent. */
  lastView: WindowViewRecord | undefined

  constructor(session: WorkspaceSessionState) {
    forgetWindowLayoutCopies()
    this.stored = structuredClone(session)
    this.window = structuredClone(session)
    // The first save after a mount carries every field.
    this.send(structuredClone(session))
  }

  /** The window edits its copy and its debounced writer sends only `fields`, built fresh. */
  save(edit: (window: WorkspaceSessionState) => void, fields: (keyof WorkspaceSessionState)[]) {
    edit(this.window)
    const slice: Record<string, unknown> = {}
    for (const field of fields) {
      slice[field] = structuredClone(this.window[field])
    }
    this.send(slice)
  }

  private send(slice: WorkspaceSessionPatch): void {
    const diff = this.acknowledged.diff(host, slice)
    const { patch, view } = entriesWithMainOwnedView(host, slice, diff.patch)
    this.lastView = view
    const args = applyWorkspaceSessionEntriesPatch(this.stored, patch)
    const saved = windowViewPatchForMain(this.stored, args, host, view)
    this.stored = { ...this.stored, ...saved.patch }
    diff.acknowledge()
    if (saved.unkept) {
      this.acknowledged.forgetEntries(host, saved.unkept)
    }
  }

  /** Main's own view and facts of every workspace. */
  mainView() {
    return windowViewRecordOf(host, this.stored, null)
  }
}

describe('sparse window saves on a main-owned layout', () => {
  beforeEach(() => forgetWindowLayoutCopies())

  it('a tab switch changes the group selection and keeps drafts, pages, scrollback, titles and pane focus', () => {
    const rig = new SaveRig(localDesktopSession())
    const before = rig.mainView()
    expect(Object.keys(before.editorDrafts ?? {})).not.toHaveLength(0)
    expect(Object.keys(before.browserTabs ?? {})).not.toHaveLength(0)
    expect(Object.keys(before.scrollback ?? {})).not.toHaveLength(0)

    rig.save((w) => (w.tabGroups![GIT_KEY]![0]!.activeTabId = 'tab-shell'), ['tabGroups'])

    const after = rig.mainView()
    expect(after.groups?.[GIT_KEY]?.['group-a']?.activeTabId).toBe('tab-shell')
    expect(after.editorDrafts).toEqual(before.editorDrafts)
    expect(after.browserTabs).toEqual(before.browserTabs)
    expect(after.scrollback).toEqual(before.scrollback)
    expect(after.terminalRows).toEqual(before.terminalRows)
    expect(after.panes).toEqual(before.panes)
    expect(after.tabLabels).toEqual(before.tabLabels)
  })

  it('a save of terminal layouts alone stores pane focus, expansion and scrollback', () => {
    const rig = new SaveRig(localDesktopSession())
    rig.save(
      (w) => {
        const layout = w.terminalLayoutsByTabId['tab-shell']!
        layout.activeLeafId = sessionLeaf(2)
        layout.expandedLeafId = sessionLeaf(2)
        layout.buffersByLeafId = { [sessionLeaf(2)]: 'echo hi\r\nhi\r\n' }
      },
      ['terminalLayoutsByTabId']
    )

    const after = rig.mainView()
    expect(after.panes?.['tab-shell']).toEqual({
      activeLeafId: sessionLeaf(2),
      expandedLeafId: sessionLeaf(2)
    })
    expect(after.scrollback?.[sessionLeaf(2)]).toMatchObject({ buffer: 'echo hi\r\nhi\r\n' })
  })

  it('a save of rows alone stores the row title and keeps the drafts', () => {
    const rig = new SaveRig(localDesktopSession())
    const before = rig.mainView()
    rig.save(
      (w) => {
        const row = w.tabsByWorktree[GIT_KEY]!.find((entry) => entry.id === 'tab-shell')!
        row.title = 'renamed'
        w.unifiedTabs![GIT_KEY]!.find((entry) => entry.id === 'tab-shell')!.label = 'renamed'
      },
      ['tabsByWorktree', 'unifiedTabs']
    )

    const after = rig.mainView()
    expect(after.terminalRows?.['tab-shell']?.title).toBe('renamed')
    expect(after.editorDrafts).toEqual(before.editorDrafts)
  })

  it('a pane focus change on a row two workspaces list reaches main', () => {
    const rig = new SaveRig(fleet())
    rig.save(
      (w) => (w.terminalLayoutsByTabId.t22!.activeLeafId = leaf(122)),
      ['terminalLayoutsByTabId']
    )
    expect(rig.mainView().panes?.t22?.activeLeafId).toBe(leaf(122))
  })

  it('a visit alone sends a record of the visited workspace, so main keeps its owner rows', () => {
    const session = fleet()
    session.unifiedTabs![key(41)] = []
    entriesWithMainOwnedView(host, session, { fields: session, entries: {} })
    const visit = { lastVisitedAtByWorktreeId: { [key(41)]: 5 } }
    const { view } = entriesWithMainOwnedView(host, visit, {
      fields: {},
      entries: { lastVisitedAtByWorktreeId: { set: { [key(41)]: 5 }, remove: [] } }
    })
    expect(view).toEqual({ workspaces: [key(41)] })
  })

  it('a fact main does not keep yet goes again with the next save', () => {
    const rig = new SaveRig(localDesktopSession())
    // The window drew a tab main has not committed: its focus is not kept, so it is not acknowledged.
    rig.save(
      (w) => {
        w.tabsByWorktree[GIT_KEY]!.push({ ...w.tabsByWorktree[GIT_KEY]![0]!, id: 'drawn' })
        w.unifiedTabs![GIT_KEY]!.push({
          ...w.unifiedTabs![GIT_KEY]![0]!,
          id: 'drawn',
          entityId: 'drawn',
          groupId: 'group-a'
        })
        w.tabGroups![GIT_KEY]![0]!.tabOrder.push('drawn')
        w.terminalLayoutsByTabId.drawn = {
          root: { type: 'leaf', leafId: sessionLeaf(9) },
          activeLeafId: sessionLeaf(9),
          expandedLeafId: sessionLeaf(9),
          ptyIdsByLeafId: {}
        }
      },
      ['tabsByWorktree', 'unifiedTabs', 'tabGroups', 'terminalLayoutsByTabId']
    )
    expect(rig.mainView().panes?.drawn).toBeUndefined()

    // Main commits the tab; the window's next terminal-layout save, in another workspace, sends the focus again.
    rig.stored = {
      ...rig.stored,
      tabsByWorktree: structuredClone(rig.window.tabsByWorktree),
      unifiedTabs: structuredClone(rig.window.unifiedTabs),
      tabGroups: structuredClone(rig.window.tabGroups),
      terminalLayoutsByTabId: {
        ...rig.stored.terminalLayoutsByTabId,
        drawn: { ...rig.window.terminalLayoutsByTabId.drawn!, expandedLeafId: null }
      }
    }
    rig.save(
      (w) => (w.terminalLayoutsByTabId['tab-notes']!.expandedLeafId = sessionLeaf(5)),
      ['terminalLayoutsByTabId']
    )
    expect(rig.mainView().panes?.drawn?.expandedLeafId).toBe(sessionLeaf(9))
  })

  it('closing a terminal tab sends a record of its workspace only', () => {
    const rig = new SaveRig(fleet())
    rig.save(
      (w) => {
        w.tabsByWorktree[key(5)] = []
        delete w.terminalLayoutsByTabId.t5
      },
      ['tabsByWorktree', 'terminalLayoutsByTabId']
    )
    expect(rig.lastView?.workspaces).toEqual([key(5)])
  })

  it('a whole snapshot replaces the window copy, so a field it emptied stays empty', () => {
    const rig = new SaveRig(localDesktopSession())
    expect(Object.keys(rig.mainView().editorDrafts ?? {})).not.toHaveLength(0)
    // The last open file closed: the shutdown snapshot carries no open files.
    const state = structuredClone(rig.window)
    delete state.openFilesByWorktree
    const { view } = withMainOwnedView({ state, hostId: host })
    expect(view?.editorDrafts).toEqual({})
  })

  it('a visit alone on the whole-field fallback, and in a whole record, covers the visited workspace', () => {
    const visited = { lastVisitedAtByWorktreeId: { [key(41)]: 5 } }
    expect(patchWithMainOwnedView(host, visited).view).toEqual({ workspaces: [key(41)] })
    const whole = windowViewRecordOf(host, { ...fleet(), ...visited }, null)
    expect(whole.workspaces).toContain(key(41))
  })

  it('closing the last browser tab on an SSH host leaves no phantom label in later saves', () => {
    const ssh = toSshExecutionHostId('box')
    const session = fleet()
    session.browserTabsByWorktree = {
      [key(3)]: [
        {
          id: 'browser-1',
          worktreeId: key(3),
          label: 'Docs',
          sessionProfileId: null,
          activePageId: 'page-1',
          pageIds: ['page-1'],
          url: 'https://example.com/docs',
          title: 'Docs',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 1_700_000_004_000
        }
      ]
    }
    const labels = (view: WindowViewRecord | undefined) =>
      Object.values(view?.tabLabels?.[key(3)] ?? {})
    const first = entriesWithMainOwnedView(ssh, session, { fields: session, entries: {} })
    expect(labels(first.view)).toContain('Docs')

    // The tab closed: the patch carries the emptied field, which the SSH slice leaves out.
    settleWindowLayoutCopies(
      { browserTabsByWorktree: {} },
      { [LOCAL_EXECUTION_HOST_ID]: {}, [ssh]: {} },
      new Set([LOCAL_EXECUTION_HOST_ID, ssh])
    )
    const unified = { unifiedTabs: structuredClone(session.unifiedTabs) }
    const next = entriesWithMainOwnedView(ssh, unified, {
      fields: {},
      entries: { unifiedTabs: { set: { [key(3)]: unified.unifiedTabs![key(3)]! }, remove: [] } }
    })
    expect(next.view?.workspaces).toEqual([key(3)])
    expect(labels(next.view)).not.toContain('Docs')
  })

  it('matches full windowViewRecordOf recompute across window-copy saves and edge cases', () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    try {
      const rig = new SaveRig(localDesktopSession())
      // Verify the direct copy builder handles clean saves without falling back to null.
      const cleanIndex = new PartitionSaveIndex()
      cleanIndex.ensureBuilt(rig.window)
      const direct = buildWindowViewRecordFromCopy(
        rig.window,
        new Set([GIT_KEY]),
        new Set(['tabGroups', 'terminalLayoutsByTabId', 'tabsByWorktree', 'unifiedTabs']),
        cleanIndex
      )
      expect(direct).not.toBeNull()
      expect(direct).toEqual(
        windowViewRecordOf(
          host,
          rig.window,
          [GIT_KEY],
          new Set(['tabGroups', 'terminalLayoutsByTabId', 'tabsByWorktree', 'unifiedTabs'])
        )
      )

      // Every save below is automatically cross-checked against full windowViewRecordOf via ORCA_LAYOUT_CACHE_ORACLE=1.
      rig.save((w) => (w.tabGroups![GIT_KEY]![0]!.activeTabId = 'tab-shell'), ['tabGroups'])
      rig.save(
        (w) => {
          w.terminalLayoutsByTabId['tab-shell']!.activeLeafId = sessionLeaf(2)
          w.terminalLayoutsByTabId['tab-shell']!.buffersByLeafId = {
            [sessionLeaf(2)]: 'copy-scrollback\r\n'
          }
        },
        ['terminalLayoutsByTabId']
      )
      rig.save(
        (w) => {
          w.tabsByWorktree[GIT_KEY]![0]!.title = 'live-renamed'
          w.unifiedTabs![GIT_KEY]![0]!.label = 'live-renamed'
          w.unifiedTabs![GIT_KEY]![0]!.lastFocusedAt = 9_999
        },
        ['tabsByWorktree', 'unifiedTabs']
      )
      rig.save(
        (w) => {
          w.openFilesByWorktree![GIT_KEY]![0]!.dirtyDraftContent = 'unsaved edit'
        },
        ['openFilesByWorktree']
      )
      rig.save(
        (w) => {
          w.browserTabsByWorktree![GIT_KEY]![0]!.title = 'Updated Page'
          w.browserTabsByWorktree![GIT_KEY]![0]!.url = 'https://example.com/updated'
        },
        ['browserTabsByWorktree']
      )
      // Locally held tab must still match full recompute.
      rig.save(
        (w) => {
          w.tabsByWorktree[GIT_KEY]!.push({ ...w.tabsByWorktree[GIT_KEY]![0]!, id: 'local-only' })
          w.unifiedTabs![GIT_KEY]!.push({
            ...w.unifiedTabs![GIT_KEY]![0]!,
            id: 'local-only',
            entityId: 'local-only',
            groupId: 'group-a'
          })
          w.terminalLayoutsByTabId['local-only'] = {
            root: { type: 'leaf', leafId: sessionLeaf(19) },
            activeLeafId: sessionLeaf(19),
            expandedLeafId: null,
            ptyIdsByLeafId: {}
          }
        },
        ['tabsByWorktree', 'unifiedTabs', 'terminalLayoutsByTabId']
      )
      // Reverted slice carrying tabsByWorktree with an empty diff still keeps the index exact.
      const prevCopy = structuredClone(rig.window)
      const revertPatch = { fields: {}, entries: {} }
      const revertResult = entriesWithMainOwnedView(
        host,
        { tabsByWorktree: prevCopy.tabsByWorktree },
        revertPatch
      )
      expect(revertResult.view).toBeUndefined()
      expect(viewRecordWorkspacesOf([prevCopy, rig.window], revertPatch)?.size).toBe(0)

      // Orphaned browser tab and duplicate PTY within one tab both match full recompute.
      rig.save(
        (w) => {
          w.browserTabsByWorktree![GIT_KEY]!.push({
            ...w.browserTabsByWorktree![GIT_KEY]![0]!,
            id: 'orphan-browser',
            title: 'Orphan Page'
          })
          w.terminalLayoutsByTabId['tab-shell'] = {
            root: {
              type: 'split',
              direction: 'vertical',
              ratio: 0.5,
              first: { type: 'leaf', leafId: sessionLeaf(21) },
              second: { type: 'leaf', leafId: sessionLeaf(22) }
            },
            activeLeafId: sessionLeaf(22),
            expandedLeafId: null,
            ptyIdsByLeafId: { [sessionLeaf(21)]: 'dup-pty', [sessionLeaf(22)]: 'dup-pty' },
            buffersByLeafId: { [sessionLeaf(21)]: 'old-buf', [sessionLeaf(22)]: 'kept-buf' }
          }
        },
        ['browserTabsByWorktree', 'terminalLayoutsByTabId']
      )
      expect(rig.lastView?.tabLabels?.[GIT_KEY]).toBeDefined()
      expect(rig.lastView?.scrollback?.[sessionLeaf(22)]).toEqual({ buffer: 'kept-buf' })
    } finally {
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })

  it('bails out on shared rows without duplicating another workspace row facts and ignores workspace order in oracle', () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    try {
      // Remove fleet's duplicate-leaf pair (w20/w21) so duplicateLeafCount is 0 and only the shared-row guard protects w23.
      const session = fleet()
      delete session.tabsByWorktree[key(20)]
      delete session.tabsByWorktree[key(21)]
      delete session.unifiedTabs![key(20)]
      delete session.unifiedTabs![key(21)]
      delete session.tabGroups![key(20)]
      delete session.tabGroups![key(21)]
      delete session.tabGroupLayouts![key(20)]
      delete session.tabGroupLayouts![key(21)]
      delete session.terminalLayoutsByTabId.t20
      delete session.terminalLayoutsByTabId.t21

      const rig = new SaveRig(session)
      // Saving unifiedTabs on w23 (which also lists w22's row t22) must NOT emit terminalRows for t22.
      rig.save(
        (w) => {
          w.unifiedTabs![key(23)]![0]!.label = 'w23-renamed'
        },
        ['unifiedTabs']
      )
      expect(rig.lastView?.terminalRows?.t23?.title).toBe('w23-renamed')
      expect(rig.lastView?.terminalRows?.t22).toBeUndefined()

      // Moving a row across workspaces causes PartitionSaveIndex's rowHomes Set order to differ from
      // viewRecordWorkspacesOf's key order; the oracle must compare workspaces as an unordered set.
      rig.save(
        (w) => {
          const moved = w.tabsByWorktree[key(1)]![0]!
          w.tabsByWorktree[key(0)]!.push(moved)
        },
        ['tabsByWorktree']
      )
      rig.save(
        (w) => {
          w.terminalLayoutsByTabId.t1!.activeLeafId = leaf(1)
          w.terminalLayoutsByTabId.t1!.buffersByLeafId = { [leaf(1)]: 'reordered-homes\r\n' }
        },
        ['terminalLayoutsByTabId']
      )
      expect(new Set(rig.lastView?.workspaces)).toEqual(new Set([key(0), key(1)]))
    } finally {
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })

  it('keyedEntriesWithMainOwnedView matches full windowViewRecordOf across consecutive title saves and rejects uninitialized hosts', () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    try {
      const base = localDesktopSession()
      const uninitializedPatch = {
        fields: {},
        entries: {
          tabsByWorktree: {
            set: { [GIT_KEY]: structuredClone(base.tabsByWorktree[GIT_KEY]!) },
            remove: []
          }
        }
      }
      expect(canKeyedEntriesWithMainOwnedView(host, uninitializedPatch)).toBe(false)
      expect(keyedEntriesWithMainOwnedView(host, uninitializedPatch)).toBeNull()

      // Seed the partition copy with an initial full save.
      entriesWithMainOwnedView(host, structuredClone(base), {
        fields: structuredClone(base),
        entries: {}
      })
      const stored = structuredClone(base)

      for (const nextTitle of ['Claude Code — Step 1', 'Codex — Step 2', 'Claude Code — Step 3']) {
        const nextRows = structuredClone(stored.tabsByWorktree[GIT_KEY]!)
        nextRows.find((entry) => entry.id === 'tab-shell')!.title = nextTitle
        const nextUnified = structuredClone(stored.unifiedTabs![GIT_KEY]!)
        nextUnified.find((entry) => entry.id === 'tab-shell')!.label = nextTitle

        const keyedPatch = {
          fields: {},
          entries: {
            tabsByWorktree: { set: { [GIT_KEY]: nextRows }, remove: [] },
            unifiedTabs: { set: { [GIT_KEY]: nextUnified }, remove: [] }
          }
        }
        expect(canKeyedEntriesWithMainOwnedView(host, keyedPatch)).toBe(true)
        const result = keyedEntriesWithMainOwnedView(host, keyedPatch)
        expect(result).not.toBeNull()
        expect(result!.patch).toEqual({ fields: {}, entries: {} })
        expect(result!.view?.workspaces).toEqual([GIT_KEY])
        expect(result!.view?.terminalRows?.['tab-shell']?.title).toBe(nextTitle)

        stored.tabsByWorktree[GIT_KEY] = nextRows
        stored.unifiedTabs![GIT_KEY] = nextUnified
      }
    } finally {
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })

  it('patchHostSlice skips empty non-browser entries writes while still sending empty browser-field saves', async () => {
    const acknowledged = new AcknowledgedWorkspaceSessionEntries()
    const calls: unknown[] = []
    const api = {
      get: async () => localDesktopSession(),
      patch: async () => {},
      patchEntries: async (
        patch: unknown,
        _hostId?: unknown,
        _relays?: unknown,
        view?: unknown
      ) => {
        calls.push({ patch, view })
        return { status: 'applied' as const }
      }
    }
    const base = localDesktopSession()
    await patchHostSlice(api, base, host, acknowledged)
    expect(calls).toHaveLength(1)

    // Unchanged non-browser slice sends 0 IPCs.
    await patchHostSlice(api, { tabsByWorktree: base.tabsByWorktree }, host, acknowledged)
    expect(calls).toHaveLength(1)

    // Unchanged browser-field slice still reaches main so evicted-guest re-listing sees the save.
    await patchHostSlice(
      api,
      { browserTabsByWorktree: base.browserTabsByWorktree },
      host,
      acknowledged
    )
    expect(calls).toHaveLength(2)
  })
})
