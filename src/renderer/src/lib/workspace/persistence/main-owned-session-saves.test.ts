// A window's debounced saves send only the fields that changed. On a main-owned layout each one becomes a view record,
// and main must keep every view fact the save did not change, and every one it did.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import * as windowViewRecordModule from '../../../../../shared/workspace-layout/persistence/window-view-record'
import {
  viewRecordWorkspacesOf,
  windowViewRecordOf,
  type WindowViewRecord
} from '../../../../../shared/workspace-layout/persistence/window-view-record'
import { verifyWindowViewRecordOracle } from './main-owned-session-view-dedup'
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
import {
  AcknowledgedWorkspaceSessionEntries,
  windowAcknowledgedSessionEntries
} from './workspace-session-acknowledged-entries'
import { seedHydratedMainOwnedSessionBaselines } from './window-layout-copy-state'
import {
  entriesWithMainOwnedView,
  forgetWindowLayoutCopies,
  seedWindowLayoutCopy,
  settleWindowLayoutCopies,
  withMainOwnedView
} from './main-owned-session-saves'
import {
  fleet,
  key
} from '../../../../../main/persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { windowViewPatchForMain } from '../../../../../main/persistence/window-save-view'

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

  it('a whole snapshot replaces the window copy, so a field it emptied stays empty', () => {
    const rig = new SaveRig(localDesktopSession())
    expect(Object.keys(rig.mainView().editorDrafts ?? {})).not.toHaveLength(0)
    // The last open file closed: the shutdown snapshot carries no open files.
    const state = structuredClone(rig.window)
    delete state.openFilesByWorktree
    const { view } = withMainOwnedView({ state, hostId: host })
    expect(view?.editorDrafts).toEqual({})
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

  it('initial post-hydration save from a seeded copy sends only changed view facts and visits', () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    try {
      const stored = fleet()
      // Add agent-session tabs so tabLabels changes can be exercised independently of terminalRows.
      for (const index of [0, 1, 2, 3]) {
        const ws = key(index)
        stored.unifiedTabs![ws]!.push({
          id: `chat-${index}`,
          entityId: `session-${index}`,
          groupId: `g-${index}`,
          worktreeId: ws,
          executionHostId: host,
          contentType: 'agent-session',
          label: `Chat ${index}`,
          customLabel: null,
          color: null,
          sortOrder: 1,
          createdAt: 1
        })
        stored.tabGroups![ws]![0]!.tabOrder.push(`chat-${index}`)
      }
      const acknowledged = new AcknowledgedWorkspaceSessionEntries()
      acknowledged.seed(host, stored)
      seedWindowLayoutCopy(host, stored)

      // 1. Unchanged initial save produces no diff and no view record.
      const unchangedDiff = acknowledged.diff(host, structuredClone(stored))
      expect(unchangedDiff.patch.fields).toEqual({})
      expect(unchangedDiff.patch.entries).toEqual({})

      // 2. Visit-only change sends only the visited workspace with zero view maps.
      const visitSlice = structuredClone(stored)
      visitSlice.lastVisitedAtByWorktreeId = {
        ...visitSlice.lastVisitedAtByWorktreeId,
        [key(5)]: 999
      }
      const visitDiff = acknowledged.diff(host, visitSlice)
      const visitMapped = entriesWithMainOwnedView(host, visitSlice, visitDiff.patch)
      expect(visitMapped.patch.fields).toEqual({})
      expect(visitMapped.patch.entries).toEqual({
        lastVisitedAtByWorktreeId: { set: { [key(5)]: 999 }, remove: [] }
      })
      expect(visitMapped.view).toEqual({ workspaces: [key(5)] })

      // 3. Re-seed and mutate 2 chat labels + 1 visit: sends ONLY tabLabels for those workspaces,
      // dropping unchanged lastFocusedAt/terminalRows/groups/panes/scrollback/editorDrafts/browserTabs.
      forgetWindowLayoutCopies()
      acknowledged.seed(host, stored)
      seedWindowLayoutCopy(host, stored)
      const edited = structuredClone(stored)
      edited.unifiedTabs![key(1)]![1]!.label = 'Renamed 1'
      edited.unifiedTabs![key(2)]![1]!.label = 'Renamed 2'
      edited.lastVisitedAtByWorktreeId = { ...edited.lastVisitedAtByWorktreeId, [key(6)]: 1234 }
      const diff = acknowledged.diff(host, edited)
      const oracleSpy = vi.spyOn(windowViewRecordModule, 'windowViewRecordOf')
      const mapped = entriesWithMainOwnedView(host, edited, diff.patch)
      // The full extraction oracle must run on the seeded initial save (not skip it).
      expect(oracleSpy).toHaveBeenCalled()
      oracleSpy.mockRestore()
      expect(() =>
        verifyWindowViewRecordOracle(
          host,
          stored,
          edited,
          diff.patch,
          new Set(['unifiedTabs', 'lastVisitedAtByWorktreeId']),
          { ...mapped.view!, workspaces: [key(1)] },
          new Set([key(6)])
        )
      ).toThrow(/renderer-window-view-record-parity/)
      expect(diff.patch.fields).toEqual({})
      expect(mapped.view).toBeDefined()
      expect(new Set(mapped.view!.workspaces)).toEqual(new Set([key(1), key(2), key(6)]))
      expect(Object.keys(mapped.view!).sort()).toEqual(['tabLabels', 'workspaces'])
      expect(mapped.view!.tabLabels?.[key(1)]?.['chat-1']).toBe('Renamed 1')
      expect(mapped.view!.tabLabels?.[key(2)]?.['chat-2']).toBe('Renamed 2')

      // Applying the narrowed view onto main produces the exact same view as the full window state.
      const args = applyWorkspaceSessionEntriesPatch(stored, mapped.patch)
      const saved = windowViewPatchForMain(stored, args, host, mapped.view)
      const nextStored = { ...stored, ...saved.patch }
      expect(windowViewRecordOf(host, nextStored, [key(1), key(2), key(6)])).toEqual(
        windowViewRecordOf(host, edited, [key(1), key(2), key(6)])
      )
    } finally {
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })

  it('the first save keeps the labels and unsaved text of a workspace hydration left out', () => {
    const stored = fleet()
    const leftOut = key(50)
    stored.unifiedTabs![leftOut]!.find((tab) => tab.contentType === 'editor')!.label = 'src/app.ts'
    stored.openFilesByWorktree![leftOut]![0]!.dirtyDraftContent = 'not saved yet'
    forgetWindowLayoutCopies()
    const slice: WorkspaceSessionPatch = {}
    for (const field of ['unifiedTabs', 'tabGroups', 'openFilesByWorktree'] as const) {
      const entries = Object.entries(stored[field]!).filter(([ws]) => ws !== leftOut)
      Reflect.set(slice, field, structuredClone(Object.fromEntries(entries)))
    }
    seedHydratedMainOwnedSessionBaselines(
      { [host]: stored },
      {
        tabsByWorktree: {},
        unifiedTabsByWorktree: slice.unifiedTabs!,
        browserTabsByWorktree: {},
        openFiles: []
      }
    )

    // The window sends the tab fields without the workspace, but not yet its terminal rows.
    const diff = windowAcknowledgedSessionEntries.diff(host, slice)
    const { patch, view } = entriesWithMainOwnedView(host, slice, diff.patch)
    const args = applyWorkspaceSessionEntriesPatch(stored, patch)
    const saved = { ...stored, ...windowViewPatchForMain(stored, args, host, view).patch }

    expect(saved.unifiedTabs![leftOut]!.map((tab) => tab.label)).toContain('src/app.ts')
    expect(saved.openFilesByWorktree![leftOut]![0]!.dirtyDraftContent).toBe('not saved yet')

    // Layouts of a row no workspace lists make the save cover all, also the one listed for its waiting text.
    const [layout] = Object.values(stored.terminalLayoutsByTabId)
    const unifiedTabs = structuredClone(slice.unifiedTabs!)
    Object.values(unifiedTabs)[0]![0]!.label = 'renamed'
    const next: WorkspaceSessionPatch = {
      unifiedTabs,
      openFilesByWorktree: stored.openFilesByWorktree,
      tabsByWorktree: { ...stored.tabsByWorktree, [leftOut]: [] },
      terminalLayoutsByTabId: { ...stored.terminalLayoutsByTabId, unlisted: layout! }
    }
    const nextDiff = windowAcknowledgedSessionEntries.diff(host, next)
    const whole = entriesWithMainOwnedView(host, next, nextDiff.patch)
    expect(whole.isWholeView).toBe(true)
    const wholeArgs = applyWorkspaceSessionEntriesPatch(saved, whole.patch)
    const later = { ...saved, ...windowViewPatchForMain(saved, wholeArgs, host, whole.view).patch }
    expect(later.unifiedTabs![leftOut]!.map((tab) => tab.label)).toContain('src/app.ts')
    expect(later.openFilesByWorktree![leftOut]![0]!.dirtyDraftContent).toBe('not saved yet')
    forgetWindowLayoutCopies()
  })
})
