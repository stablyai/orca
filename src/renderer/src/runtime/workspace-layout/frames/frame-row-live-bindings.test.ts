import { afterEach, describe, expect, it } from 'vitest'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { PublishedPane } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import type { AppState } from '@/store/types'
import { setActivityTerminalPortals } from '@/components/activity/terminal-portal/activity-terminal-portal'
import { frameRowLiveBindingsPatch } from './frame-row-live-bindings'

type PatchState = Parameters<typeof frameRowLiveBindingsPatch>[0]

const row = (id: string): TerminalTab =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the patch reads only id and ptyId of a row.
  ({ id, worktreeId: 'ws', ptyId: null, title: id }) as TerminalTab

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

const stateOf = (
  tabId: string,
  ptyIds: string[],
  bindings: Record<string, string>,
  view: Partial<Pick<AppState, 'activeView' | 'activeWorktreeId'>> = {}
): PatchState =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the patch and its drawn-tab check read.
  ({
    tabsByWorktree: { ws: [row(tabId)] },
    ptyIdsByTabId: { [tabId]: ptyIds },
    terminalLayoutsByTabId: {
      [tabId]: { root: null, activeLeafId: null, expandedLeafId: null, ptyIdsByLeafId: bindings }
    },
    activeView: 'terminal',
    activeWorktreeId: null,
    groupsByWorktree: { ws: [{ id: 'g', activeTabId: `u-${tabId}` }] },
    unifiedTabsByWorktree: { ws: [{ id: `u-${tabId}`, entityId: tabId, groupId: 'g' }] },
    ...view
  }) as unknown as PatchState

afterEach(() => setActivityTerminalPortals([]))

describe('frameRowLiveBindingsPatch', () => {
  it('binds rows to their live terminal, except a tab the window holds', () => {
    const cache = cacheOf({
      held: [{ leafId: 'leaf-held', ptyId: 'pty-held' }],
      free: [{ leafId: 'leaf-free', ptyId: 'pty-free' }]
    })
    const state = {
      ...stateOf('free', [], {}),
      tabsByWorktree: { ws: [row('held'), row('free')] },
      ptyIdsByTabId: { held: ['pty-window'] }
    }
    const patch = frameRowLiveBindingsPatch(state, cache, ['ws'], (_key, tabId) => tabId === 'held')

    expect(patch.tabsByWorktree?.ws?.map((tab) => [tab.id, tab.ptyId])).toEqual([
      ['held', null],
      ['free', 'pty-free']
    ])
    expect(patch.ptyIdsByTabId).toEqual({ held: ['pty-window'], free: ['pty-free'] })
  })

  it('drops a slept tab from the live record unless the window draws it, keeping the wake hint', () => {
    const cache = cacheOf({ t: [{ leafId: 'a', status: 'sleeping' }] })
    const hidden = stateOf('t', ['pty-a'], { a: 'pty-a' }, { activeWorktreeId: 'other' })
    const patch = frameRowLiveBindingsPatch(hidden, cache, ['ws'])
    expect(patch.ptyIdsByTabId).toEqual({ t: [] })
    expect(patch).not.toHaveProperty('terminalLayoutsByTabId')
    expect(patch.tabsByWorktree).toBeUndefined()

    const drawn = stateOf('t', ['pty-a'], { a: 'pty-a' }, { activeWorktreeId: 'ws' })
    expect(frameRowLiveBindingsPatch(drawn, cache, ['ws']).ptyIdsByTabId).toBeUndefined()

    // Settings or Activity hide the Terminal view but keep the active workspace.
    const settings = stateOf(
      't',
      ['pty-a'],
      { a: 'pty-a' },
      {
        activeWorktreeId: 'ws',
        activeView: 'settings'
      }
    )
    expect(frameRowLiveBindingsPatch(settings, cache, ['ws']).ptyIdsByTabId).toEqual({ t: [] })

    const activity = stateOf(
      't',
      ['pty-a'],
      { a: 'pty-a' },
      {
        activeWorktreeId: 'ws',
        activeView: 'activity'
      }
    )
    expect(frameRowLiveBindingsPatch(activity, cache, ['ws']).ptyIdsByTabId).toEqual({ t: [] })
    setActivityTerminalPortals([
      {
        slotId: 's',
        requestToken: 'r',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drawn-tab check reads only the routing fields.
        target: {} as HTMLElement,
        worktreeId: 'ws',
        tabId: 't',
        paneKey: 't:a',
        active: true
      }
    ])
    expect(frameRowLiveBindingsPatch(activity, cache, ['ws']).ptyIdsByTabId).toBeUndefined()
  })

  it('drops only the slept panes of a split tab, never a starting or live one', () => {
    const hidden = { activeWorktreeId: 'other' }
    const starting = cacheOf({
      t: [
        { leafId: 'a', ptyId: 'pty-a', status: 'sleeping' },
        { leafId: 'b', status: 'starting' }
      ]
    })
    const withStarting = stateOf('t', ['pty-a', 'pty-b'], { a: 'pty-a', b: 'pty-b' }, hidden)
    expect(frameRowLiveBindingsPatch(withStarting, starting, ['ws']).ptyIdsByTabId).toEqual({
      t: ['pty-b']
    })

    const live = cacheOf({
      t: [
        { leafId: 'a', status: 'sleeping' },
        { leafId: 'c', ptyId: 'pty-c' }
      ]
    })
    const withLive = stateOf('t', ['pty-a', 'pty-c'], { a: 'pty-a', c: 'pty-c' }, hidden)
    expect(frameRowLiveBindingsPatch(withLive, live, ['ws']).ptyIdsByTabId).toEqual({
      t: ['pty-c']
    })
  })
})
