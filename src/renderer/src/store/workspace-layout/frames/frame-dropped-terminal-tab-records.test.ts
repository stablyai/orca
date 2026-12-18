import { describe, expect, it } from 'vitest'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  buildLayoutFrameStorePatch,
  type LayoutFrameStoreState
} from './workspace-layout-frame-store-patch'
import type { LayoutFrameSlices } from './workspace-layout-frame-slices'
import type { DroppedTabRecordsState } from './frame-dropped-terminal-tab-records'

type ExtendedFrameState = LayoutFrameStoreState &
  DroppedTabRecordsState & {
    activeWorktreeId?: string | null
    activeTabId?: string | null
    pendingStartupByTabId?: Record<string, { command: string }>
  }

const tab = (id: string, worktreeId: string, overrides: Partial<TerminalTab> = {}): TerminalTab =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only the terminal tab fields exercised by frame patch merging and retirement.
  ({ id, worktreeId, ptyId: null, title: id, ...overrides }) as TerminalTab

function baseState(overrides: Partial<ExtendedFrameState> = {}): ExtendedFrameState {
  return {
    activeWorktreeId: 'ws-a',
    activeTabId: null,
    tabsByWorktree: {},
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
    ptyIdsByTabId: {},
    localOnlyScrollbackByTabId: {},
    pendingStartupByTabId: {},
    openFiles: [],
    browserPagesByWorkspace: {},
    remoteBrowserPageHandlesByPageId: {},
    ...overrides
  }
}

function frameSlices(overrides: Partial<LayoutFrameSlices> = {}): LayoutFrameSlices {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply all slices read by buildLayoutFrameStorePatch for terminal tabs.
  return {
    ...baseState(),
    editorDrafts: {},
    markdownFrontmatterVisible: {},
    ...overrides
  } as unknown as LayoutFrameSlices
}

describe('buildLayoutFrameStorePatch server-close and reopen edge cases', () => {
  it('clears global activeTabId when the server closes the last focused tab in the active workspace', () => {
    const state = baseState({
      activeWorktreeId: 'ws-a',
      activeTabId: 'focused',
      tabsByWorktree: { 'ws-a': [tab('focused', 'ws-a', { ptyId: 'remote:env:pty-1' })] },
      activeTabIdByWorktree: { 'ws-a': 'focused' },
      terminalLayoutsByTabId: {
        focused: {
          root: { type: 'leaf', leafId: 'leaf-1' },
          activeLeafId: 'leaf-1',
          expandedLeafId: null,
          ptyIdsByLeafId: { 'leaf-1': 'remote:env:pty-1' }
        }
      },
      ptyIdsByTabId: { focused: ['remote:env:pty-1'] },
      localOnlyScrollbackByTabId: { focused: { 'leaf-1': 'hello' } }
    })

    const patch = buildLayoutFrameStorePatch(
      state,
      frameSlices({
        tabsByWorktree: { 'ws-a': [] },
        activeTabIdByWorktree: { 'ws-a': null },
        terminalLayoutsByTabId: {}
      }),
      ['ws-a']
    )

    const merged = { ...state, ...patch }
    expect(merged.tabsByWorktree['ws-a']).toEqual([])
    expect(merged.ptyIdsByTabId.focused).toBeUndefined()
    expect(merged.localOnlyScrollbackByTabId.focused).toBeUndefined()
    expect(merged.terminalLayoutsByTabId.focused).toBeUndefined()
    expect(merged.activeTabId).toBeNull()
  })

  it('drops the closed pane PTY binding and scrollback when the server closes one pane of a split tab', () => {
    const state = baseState({
      tabsByWorktree: { 'ws-a': [tab('split-tab', 'ws-a', { ptyId: 'remote:env:pty-1' })] },
      terminalLayoutsByTabId: {
        'split-tab': {
          root: {
            type: 'split',
            direction: 'vertical',
            ratio: 0.5,
            first: { type: 'leaf', leafId: 'leaf-1' },
            second: { type: 'leaf', leafId: 'leaf-2' }
          },
          activeLeafId: 'leaf-2',
          expandedLeafId: null,
          ptyIdsByLeafId: {
            'leaf-1': 'remote:env:pty-1',
            'leaf-2': 'remote:env:pty-2'
          }
        }
      },
      ptyIdsByTabId: { 'split-tab': ['remote:env:pty-1', 'remote:env:pty-2'] },
      localOnlyScrollbackByTabId: {
        'split-tab': { 'leaf-1': 'keep me', 'leaf-2': 'drop me' }
      }
    })

    const patch = buildLayoutFrameStorePatch(
      state,
      frameSlices({
        tabsByWorktree: { 'ws-a': [tab('split-tab', 'ws-a')] },
        terminalLayoutsByTabId: {
          'split-tab': {
            root: { type: 'leaf', leafId: 'leaf-1' },
            activeLeafId: 'leaf-1',
            expandedLeafId: null,
            ptyIdsByLeafId: { 'leaf-1': 'remote:env:pty-1' }
          }
        }
      }),
      ['ws-a']
    )

    const merged = { ...state, ...patch }
    expect(merged.terminalLayoutsByTabId['split-tab']?.ptyIdsByLeafId).toEqual({
      'leaf-1': 'remote:env:pty-1'
    })
    expect(merged.ptyIdsByTabId['split-tab']).toEqual(['remote:env:pty-1'])
    expect(merged.localOnlyScrollbackByTabId['split-tab']).toEqual({ 'leaf-1': 'keep me' })
  })

  it('retires all bindings when the server closes an entire split tab', () => {
    const state = baseState({
      tabsByWorktree: { 'ws-a': [tab('split-tab', 'ws-a', { ptyId: 'remote:env:pty-1' })] },
      terminalLayoutsByTabId: {
        'split-tab': {
          root: {
            type: 'split',
            direction: 'vertical',
            ratio: 0.5,
            first: { type: 'leaf', leafId: 'leaf-1' },
            second: { type: 'leaf', leafId: 'leaf-2' }
          },
          activeLeafId: 'leaf-1',
          expandedLeafId: null,
          ptyIdsByLeafId: {
            'leaf-1': 'remote:env:pty-1',
            'leaf-2': 'remote:env:pty-2'
          }
        }
      },
      ptyIdsByTabId: { 'split-tab': ['remote:env:pty-1', 'remote:env:pty-2'] },
      localOnlyScrollbackByTabId: {
        'split-tab': { 'leaf-1': 'pane 1', 'leaf-2': 'pane 2' }
      }
    })

    const patch = buildLayoutFrameStorePatch(
      state,
      frameSlices({
        tabsByWorktree: { 'ws-a': [] },
        terminalLayoutsByTabId: {}
      }),
      ['ws-a']
    )

    const merged = { ...state, ...patch }
    expect(merged.ptyIdsByTabId['split-tab']).toBeUndefined()
    expect(merged.localOnlyScrollbackByTabId['split-tab']).toBeUndefined()
    expect(merged.terminalLayoutsByTabId['split-tab']).toBeUndefined()
  })

  it('drops pendingStartupByTabId when the server closes a tab mid-start', () => {
    const state = baseState({
      tabsByWorktree: {
        'ws-a': [tab('mid-start', 'ws-a', { ptyId: null, pendingActivationSpawn: true })]
      },
      terminalLayoutsByTabId: {
        'mid-start': {
          root: { type: 'leaf', leafId: 'leaf-1' },
          activeLeafId: 'leaf-1',
          expandedLeafId: null,
          ptyIdsByLeafId: {}
        }
      },
      ptyIdsByTabId: { 'mid-start': [] },
      pendingStartupByTabId: { 'mid-start': { command: 'npm test' } }
    })

    const patch = buildLayoutFrameStorePatch(
      state,
      frameSlices({
        tabsByWorktree: { 'ws-a': [] },
        terminalLayoutsByTabId: {}
      }),
      ['ws-a']
    )

    const merged = { ...state, ...patch }
    expect(merged.ptyIdsByTabId['mid-start']).toBeUndefined()
    expect(merged.terminalLayoutsByTabId['mid-start']).toBeUndefined()
    expect(merged.pendingStartupByTabId?.['mid-start']).toBeUndefined()
  })

  it('drops stale PTY binding and scrollback when a server closes and recreates a tab with the same id in one frame', () => {
    const state = baseState({
      tabsByWorktree: {
        'ws-a': [tab('reused', 'ws-a', { ptyId: 'remote:env:pty-old', createdAt: 1000 })]
      },
      terminalLayoutsByTabId: {
        reused: {
          root: { type: 'leaf', leafId: 'leaf-old' },
          activeLeafId: 'leaf-old',
          expandedLeafId: null,
          ptyIdsByLeafId: { 'leaf-old': 'remote:env:pty-old' }
        }
      },
      ptyIdsByTabId: { reused: ['remote:env:pty-old'] },
      localOnlyScrollbackByTabId: { reused: { 'leaf-old': 'stale output from closed tab' } }
    })

    // Close + recreate coalesced into one flush or arriving together in a reconnect snapshot.
    const patch = buildLayoutFrameStorePatch(
      state,
      frameSlices({
        tabsByWorktree: {
          'ws-a': [tab('reused', 'ws-a', { ptyId: null, createdAt: 2000 })]
        },
        terminalLayoutsByTabId: {
          reused: {
            root: { type: 'leaf', leafId: 'leaf-new' },
            activeLeafId: 'leaf-new',
            expandedLeafId: null,
            ptyIdsByLeafId: { 'leaf-new': 'remote:env:pty-new' }
          }
        }
      }),
      ['ws-a']
    )

    const merged = { ...state, ...patch }
    expect(merged.terminalLayoutsByTabId.reused?.ptyIdsByLeafId).toEqual({
      'leaf-new': 'remote:env:pty-new'
    })
    expect(merged.ptyIdsByTabId.reused ?? []).not.toContain('remote:env:pty-old')
    expect(merged.localOnlyScrollbackByTabId.reused?.['leaf-old']).toBeUndefined()
    expect(merged.tabsByWorktree['ws-a']?.[0]?.ptyId).not.toBe('remote:env:pty-old')
  })

  it('keeps a terminal that moved to another pane of the same tab', () => {
    const state = baseState({
      tabsByWorktree: { 'ws-a': [tab('moved-pane', 'ws-a', { ptyId: 'remote:env:pty-1' })] },
      terminalLayoutsByTabId: {
        'moved-pane': {
          root: { type: 'leaf', leafId: 'leaf-old' },
          activeLeafId: 'leaf-old',
          expandedLeafId: null,
          ptyIdsByLeafId: { 'leaf-old': 'remote:env:pty-1' }
        }
      },
      ptyIdsByTabId: { 'moved-pane': ['remote:env:pty-1'] }
    })

    const patch = buildLayoutFrameStorePatch(
      state,
      frameSlices({
        tabsByWorktree: { 'ws-a': [tab('moved-pane', 'ws-a')] },
        terminalLayoutsByTabId: {
          'moved-pane': {
            root: { type: 'leaf', leafId: 'leaf-new' },
            activeLeafId: 'leaf-new',
            expandedLeafId: null,
            ptyIdsByLeafId: { 'leaf-new': 'remote:env:pty-1' }
          }
        }
      }),
      ['ws-a']
    )

    const merged = { ...state, ...patch }
    expect(merged.ptyIdsByTabId['moved-pane']).toEqual(['remote:env:pty-1'])
    expect(merged.tabsByWorktree['ws-a']?.[0]?.ptyId).toBe('remote:env:pty-1')
  })
})
