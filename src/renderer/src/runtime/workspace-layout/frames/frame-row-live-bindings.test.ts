import { describe, expect, it } from 'vitest'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { PublishedPane } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { frameRowLiveBindingsPatch } from './frame-row-live-bindings'

const row = (id: string, ptyId: string | null = null): TerminalTab =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the patch reads only id and ptyId of a row.
  ({ id, worktreeId: 'ws', ptyId, title: id }) as TerminalTab

const cacheOf = (panesByTab: Record<string, Partial<PublishedPane>[]>): WorkspaceLayoutCache =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a minimal published layout with only the tab and pane fields the patch reads.
  ({
    ws: {
      worktreeId: 'ws',
      groups: [],
      tabs: Object.entries(panesByTab).map(([id, panes]) => ({
        id,
        kind: 'terminal',
        entityId: id,
        executionHostId: 'runtime:env',
        createdAt: 1,
        customTitle: null,
        color: null,
        terminal: { root: null, panes }
      })),
      editorFiles: [],
      browserTabs: []
    }
  }) as unknown as WorkspaceLayoutCache

describe('frameRowLiveBindingsPatch', () => {
  it('binds rows to their live terminal, except a tab the window holds', () => {
    const cache = cacheOf({
      held: [{ leafId: 'leaf-held', ptyId: 'pty-held' }],
      free: [{ leafId: 'leaf-free', ptyId: 'pty-free' }]
    })
    const state = {
      tabsByWorktree: { ws: [row('held'), row('free')] },
      ptyIdsByTabId: { held: ['pty-window'] },
      terminalLayoutsByTabId: {}
    }
    const patch = frameRowLiveBindingsPatch(state, cache, ['ws'], (_key, tabId) => tabId === 'held')

    expect(patch.tabsByWorktree?.ws?.map((tab) => [tab.id, tab.ptyId])).toEqual([
      ['held', null],
      ['free', 'pty-free']
    ])
    expect(patch.ptyIdsByTabId).toEqual({ held: ['pty-window'], free: ['pty-free'] })
  })

  it('drops fully slept tabs from live activity while keeping wake hints and held tabs intact', () => {
    const cache = cacheOf({
      slept: [{ leafId: 'a', status: 'sleeping' }],
      held: [{ leafId: 'b', status: 'sleeping' }]
    })
    const patch = frameRowLiveBindingsPatch(
      {
        tabsByWorktree: { ws: [row('slept', 'pty-a'), row('held', 'pty-b')] },
        ptyIdsByTabId: { slept: ['pty-a'], held: ['pty-b'] },
        terminalLayoutsByTabId: {}
      },
      cache,
      ['ws'],
      (_key, tabId) => tabId === 'held'
    )

    expect(patch.ptyIdsByTabId).toEqual({ slept: [], held: ['pty-b'] })
    expect(patch.tabsByWorktree).toBeUndefined()
  })

  it('drops only sleeping panes in split tabs using pre-frame leaf bindings', () => {
    const mixedStarting = cacheOf({
      t: [
        { leafId: 'a', status: 'sleeping' },
        { leafId: 'b', status: 'starting' }
      ]
    })
    const preFrameLayouts = {
      t: {
        root: null,
        activeLeafId: null,
        expandedLeafId: null,
        ptyIdsByLeafId: { a: 'pty-a', b: 'pty-b' }
      }
    }
    const postFrameState = {
      tabsByWorktree: { ws: [row('t', 'pty-a')] },
      ptyIdsByTabId: { t: ['pty-a', 'pty-b'] },
      terminalLayoutsByTabId: {
        t: { root: null, activeLeafId: null, expandedLeafId: null, ptyIdsByLeafId: {} }
      }
    }
    expect(
      frameRowLiveBindingsPatch(postFrameState, mixedStarting, ['ws'], () => false, preFrameLayouts)
        .ptyIdsByTabId
    ).toEqual({ t: ['pty-b'] })

    const mixedLive = cacheOf({
      t: [
        { leafId: 'a', status: 'sleeping' },
        { leafId: 'c', ptyId: 'pty-c' }
      ]
    })
    expect(
      frameRowLiveBindingsPatch(
        {
          tabsByWorktree: { ws: [row('t', 'pty-a')] },
          ptyIdsByTabId: { t: ['pty-a', 'pty-c'] },
          terminalLayoutsByTabId: {}
        },
        mixedLive,
        ['ws']
      ).ptyIdsByTabId
    ).toEqual({ t: ['pty-c'] })
  })
})
