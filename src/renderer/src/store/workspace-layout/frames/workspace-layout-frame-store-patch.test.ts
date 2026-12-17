import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  buildLayoutFrameStorePatch,
  type LayoutFrameStoreState
} from './workspace-layout-frame-store-patch'
import { buildLayoutFrameSlices, type LayoutFrameSlices } from './workspace-layout-frame-slices'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { DroppedTabRecordsState } from './frame-dropped-terminal-tab-records'
import {
  readRecordChanges,
  readTabMapChanges
} from '../../record-transitions/keyed-record-change-reads'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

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

  // Readers update only what a write names; a full resync would rescan every workspace per frame.
  it('names only the framed workspace and its changed rows in every slice it writes', () => {
    const others = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`w${i}`, [tab(`t${i}`, `w${i}`)]])
    )
    const layout = (leafId: string) => ({
      root: { type: 'leaf' as const, leafId },
      activeLeafId: leafId,
      expandedLeafId: null
    })
    const state = {
      ...storeState({ ...others, a: [tab('a1', 'a'), tab('a2', 'a')] }),
      activeTabIdByWorktree: {
        ...Object.fromEntries(Object.keys(others).map((k) => [k, k])),
        a: 'a1'
      },
      terminalLayoutsByTabId: { a1: layout('l1'), a2: layout('l2'), t0: layout('l0') }
    }
    const renamed = { ...tab('a1', 'a'), title: 'renamed' }
    const built = {
      ...frame({ a: [renamed, tab('a2', 'a')] }),
      activeTabIdByWorktree: { a: 'a2' },
      terminalLayoutsByTabId: { a1: layout('l1'), a2: layout('l2b') }
    }
    const patch = buildLayoutFrameStorePatch(state, built, ['a'])

    expect(Object.keys(patch).sort()).toEqual(
      ['activeTabIdByWorktree', 'tabsByWorktree', 'terminalLayoutsByTabId'].sort()
    )
    const tabs = readTabMapChanges(patch.tabsByWorktree!, state.tabsByWorktree)
    expect(tabs?.kind === 'addressed' && [[...tabs.workspaceIds], [...tabs.tabIds]]).toEqual([
      ['a'],
      ['a1']
    ])
    const active = readRecordChanges(patch.activeTabIdByWorktree!, state.activeTabIdByWorktree)
    expect(active?.kind === 'addressed' && [...active.keys]).toEqual(['a'])
    const layouts = readRecordChanges(patch.terminalLayoutsByTabId!, state.terminalLayoutsByTabId)
    expect(layouts?.kind === 'addressed' && [...layouts.keys]).toEqual(['a2'])
  })
})

describe('buildLayoutFrameSlices group fallback selection', () => {
  const layoutWithTwoSurvivingTabs = (worktreeId: string): PublishedWorkspaceLayout => ({
    worktreeId,
    groups: [
      { id: 'group-a', tabIds: ['tab-chat', 'tab-term-1'] },
      { id: 'group-b', tabIds: ['tab-term-2'] }
    ],
    groupLayout: {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: 'group-a' },
      second: { type: 'leaf', groupId: 'group-b' }
    },
    tabs: [
      {
        id: 'tab-chat',
        kind: 'agent-session',
        entityId: 'tab-chat',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: null,
        color: null,
        isPinned: false,
        isPreview: false
      },
      {
        id: 'tab-term-1',
        kind: 'terminal',
        entityId: 'tab-term-1',
        executionHostId: 'local',
        createdAt: 2,
        customTitle: null,
        color: null,
        isPinned: false,
        isPreview: false,
        terminal: {
          root: { type: 'leaf', leafId: '00000000-0000-4000-8000-000000000001' },
          panes: [{ leafId: '00000000-0000-4000-8000-000000000001' }]
        }
      },
      {
        id: 'tab-term-2',
        kind: 'terminal',
        entityId: 'tab-term-2',
        executionHostId: 'local',
        createdAt: 3,
        customTitle: null,
        color: null,
        isPinned: false,
        isPreview: false,
        terminal: {
          root: { type: 'leaf', leafId: '00000000-0000-4000-8000-000000000002' },
          panes: [{ leafId: '00000000-0000-4000-8000-000000000002' }]
        }
      }
    ],
    editorFiles: [],
    browserTabs: []
  })

  it('picks the most recently active surviving tab instead of tabOrder[0] when a group loses its active tab', () => {
    const wt = 'repo::/wt'
    const slices = buildLayoutFrameSlices({
      layouts: { [wt]: layoutWithTwoSurvivingTabs(wt) },
      facts: {
        tabLabels: { [wt]: { 'tab-chat': 'Chat' } },
        terminalRows: {},
        scrollback: {},
        browserTabs: {},
        browserPagesByWorkspace: {},
        localOnlyScrollbackByTabId: {}
      },
      view: {
        activeRepoId: null,
        activeWorktreeId: wt,
        activeTabId: 'tab-term-2',
        activeTabIdByWorktree: { [wt]: 'tab-term-2' },
        activeGroupIdByWorktree: { [wt]: 'group-b' },
        activeFileIdByWorktree: {},
        activeBrowserTabIdByWorktree: {},
        activeTabTypeByWorktree: { [wt]: 'terminal' },
        markdownFrontmatterVisible: {},
        groups: {
          [wt]: {
            'group-a': {
              activeTabId: 'tab-term-2',
              recentTabIds: ['tab-chat', 'tab-term-1', 'tab-term-2']
            },
            'group-b': {
              activeTabId: 'tab-term-2',
              recentTabIds: ['tab-term-2']
            }
          }
        },
        lastFocusedAt: {},
        panes: {},
        editorDrafts: {}
      }
    })
    const groupA = slices.groupsByWorktree[wt]?.find((group) => group.id === 'group-a')
    expect(groupA?.activeTabId).toBe('tab-term-1')
    expect(groupA?.recentTabIds).toEqual(['tab-chat', 'tab-term-1'])
  })

  it('falls back to tabOrder[0] when a group has no surviving recentTabIds', () => {
    const wt = 'repo::/wt'
    const slices = buildLayoutFrameSlices({
      layouts: { [wt]: layoutWithTwoSurvivingTabs(wt) },
      facts: {
        tabLabels: { [wt]: { 'tab-chat': 'Chat' } },
        terminalRows: {},
        scrollback: {},
        browserTabs: {},
        browserPagesByWorkspace: {},
        localOnlyScrollbackByTabId: {}
      },
      view: {
        activeRepoId: null,
        activeWorktreeId: wt,
        activeTabId: 'tab-term-2',
        activeTabIdByWorktree: { [wt]: 'tab-term-2' },
        activeGroupIdByWorktree: { [wt]: 'group-b' },
        activeFileIdByWorktree: {},
        activeBrowserTabIdByWorktree: {},
        activeTabTypeByWorktree: { [wt]: 'terminal' },
        markdownFrontmatterVisible: {},
        groups: {
          [wt]: {
            'group-a': { activeTabId: 'tab-term-2', recentTabIds: ['tab-term-2'] },
            'group-b': { activeTabId: 'tab-term-2', recentTabIds: ['tab-term-2'] }
          }
        },
        lastFocusedAt: {},
        panes: {},
        editorDrafts: {}
      }
    })
    const groupA = slices.groupsByWorktree[wt]?.find((group) => group.id === 'group-a')
    expect(groupA?.activeTabId).toBe('tab-chat')
  })
})

describe('buildLayoutFrameStorePatch focus after main closes the focused split', () => {
  const wt = 'repo::/wt'
  const leaf = (groupId: string) => ({ type: 'leaf' as const, groupId })
  const terminalTab = (id: string, createdAt: number) => {
    const leafId = `00000000-0000-4000-8000-00000000000${createdAt}`
    return {
      id,
      kind: 'terminal' as const,
      entityId: id,
      executionHostId: 'local' as const,
      createdAt,
      customTitle: null,
      color: null,
      isPinned: false,
      isPreview: false,
      terminal: { root: { type: 'leaf' as const, leafId }, panes: [{ leafId }] }
    }
  }

  // [A | N | B] as ((A | N) | B), focus in B; main closed B's last tab, so its frame drops B.
  it('focuses the group beside the closed one, as a window close does', () => {
    const aAndN = {
      type: 'split' as const,
      direction: 'horizontal' as const,
      first: leaf('group-a'),
      second: leaf('group-n')
    }
    const afterClose: PublishedWorkspaceLayout = {
      worktreeId: wt,
      groups: [
        { id: 'group-a', tabIds: ['tab-a'] },
        { id: 'group-n', tabIds: ['tab-n'] }
      ],
      groupLayout: aAndN,
      tabs: [terminalTab('tab-a', 1), terminalTab('tab-n', 2)],
      editorFiles: [],
      browserTabs: []
    }
    const slices = buildLayoutFrameSlices({
      layouts: { [wt]: afterClose },
      facts: {
        tabLabels: {},
        terminalRows: {},
        scrollback: {},
        browserTabs: {},
        browserPagesByWorkspace: {},
        localOnlyScrollbackByTabId: {}
      },
      view: {
        activeRepoId: null,
        activeWorktreeId: wt,
        activeTabId: null,
        activeTabIdByWorktree: {},
        activeGroupIdByWorktree: { [wt]: 'group-b' },
        activeFileIdByWorktree: {},
        activeBrowserTabIdByWorktree: {},
        activeTabTypeByWorktree: {},
        markdownFrontmatterVisible: {},
        groups: {},
        lastFocusedAt: {},
        panes: {},
        editorDrafts: {}
      }
    })
    const group = (id: string, tabId: string) => ({
      id,
      worktreeId: wt,
      activeTabId: tabId,
      tabOrder: [tabId]
    })
    const state = {
      ...storeState({}),
      groupsByWorktree: {
        [wt]: [group('group-a', 'tab-a'), group('group-b', 'tab-b'), group('group-n', 'tab-n')]
      },
      layoutByWorktree: {
        [wt]: {
          type: 'split' as const,
          direction: 'horizontal' as const,
          first: aAndN,
          second: leaf('group-b')
        }
      },
      activeGroupIdByWorktree: { [wt]: 'group-b' }
    }

    const patch = buildLayoutFrameStorePatch(state, slices, [wt])

    expect(patch.activeGroupIdByWorktree?.[wt]).toBe('group-n')
  })
})
