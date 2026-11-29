import { describe, expect, it } from 'vitest'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  buildLayoutFrameStorePatch,
  type LayoutFrameStoreState
} from './workspace-layout-frame-store-patch'
import type { LayoutFrameSlices } from './workspace-layout-frame-slices'
import type { DroppedTabRecordsState } from './frame-dropped-terminal-tab-records'

const tab = (id: string, worktreeId: string): TerminalTab =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id and worktreeId are read by the patch's binding retirement.
  ({ id, worktreeId, ptyId: null, title: id }) as TerminalTab

function storeState(
  tabsByWorktree: Record<string, TerminalTab[]>
): LayoutFrameStoreState & DroppedTabRecordsState {
  return {
    tabsByWorktree,
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    layoutByWorktree: {},
    activeGroupIdByWorktree: {},
    activeTabIdByWorktree: {},
    activeFileIdByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeTabTypeByWorktree: {},
    browserTabsByWorktree: {},
    terminalLayoutsByTabId: {},
    ptyIdsByTabId: { closed: ['pty-closed'], kept: ['pty-kept'], moved: ['pty-moved'] },
    localOnlyScrollbackByTabId: { closed: { leaf: 'old output' } },
    openFiles: [],
    browserPagesByWorkspace: {},
    remoteBrowserPageHandlesByPageId: {}
  }
}

function frame(tabsByWorktree: Record<string, TerminalTab[]>): LayoutFrameSlices {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the patch reads only these slices of a frame with no editors, pages or groups.
  return {
    ...storeState(tabsByWorktree),
    editorDrafts: {},
    markdownFrontmatterVisible: {}
  } as unknown as LayoutFrameSlices
}

describe('buildLayoutFrameStorePatch', () => {
  it('retires the window binding of a tab main dropped, and only that tab', () => {
    const state = storeState({
      a: [tab('closed', 'a'), tab('kept', 'a')],
      b: [tab('moved', 'b')]
    })
    const patch = buildLayoutFrameStorePatch(state, frame({ a: [tab('kept', 'a')] }), ['a'])

    expect(patch.ptyIdsByTabId).toEqual({ kept: ['pty-kept'], moved: ['pty-moved'] })
    expect(patch.localOnlyScrollbackByTabId).toEqual({})
  })

  // Order matters: a flush builds the destination ([to], new) before the source ([from], shown).
  it.each([
    [
      'a tab moved into a newly shown workspace',
      { from: [tab('moved', 'from'), tab('stays', 'from')], to: [tab('moved', 'to')] }
    ],
    ['a renamed workspace', { from: [tab('moved', 'from')], to: [tab('moved', 'to')] }]
  ])('keeps the live state of %s when its old workspace builds last', (_name, tabs) => {
    const layout = {
      root: { type: 'leaf' as const, leafId: 'leaf' },
      activeLeafId: 'leaf',
      expandedLeafId: null,
      ptyIdsByLeafId: { leaf: 'pty-moved' }
    }
    const page = { id: 'page-1', workspaceId: 'browser-moved', url: 'https://example.com' }
    const browserTab = { id: 'browser-moved', worktreeId: 'from' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: browser records with only the ids and fields the patch reads.
    const state = {
      ...storeState(tabs),
      terminalLayoutsByTabId: { moved: layout },
      browserTabsByWorktree: { from: [browserTab], to: [{ ...browserTab, worktreeId: 'to' }] },
      browserPagesByWorkspace: { 'browser-moved': [page] }
    } as unknown as LayoutFrameStoreState & DroppedTabRecordsState
    const fromNow = tabs.from.filter((row) => row.id !== 'moved')
    const patch = buildLayoutFrameStorePatch(
      state,
      frame(fromNow.length > 0 ? { from: fromNow } : {}),
      ['from']
    )
    const after = { ...state, ...patch }

    expect(after.terminalLayoutsByTabId.moved).toEqual(layout)
    expect(after.ptyIdsByTabId.moved).toEqual(['pty-moved'])
    expect(after.browserPagesByWorkspace['browser-moved']).toEqual([page])
  })
})
