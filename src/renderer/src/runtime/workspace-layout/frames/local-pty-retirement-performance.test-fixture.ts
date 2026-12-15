import { expect } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordChanges } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type {
  TerminalPaneLayoutNode,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'
import { NO_HELD_TABS } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'
import {
  createLocalPaneRetirementTracker,
  frameRetiredLocalRowBindingsPatch
} from './workspace-layout-frame-builds'

export function seed(width: number, depth: number) {
  let visits = 0
  let paneReads = 0
  const tabs = Array.from({ length: width }, (_, i) => {
    const id = `tab-${i}`
    const panes = Array.from({ length: depth }, (_, j) => ({
      leafId: `${id}-${j}`,
      get ptyId() {
        paneReads++
        return `old-${i}-${j}`
      },
      ptyGeneration: 1
    }))
    const root = panes.slice(1).reduce<TerminalPaneLayoutNode>(
      (first, pane) => ({
        type: 'split',
        direction: 'vertical',
        first,
        second: { type: 'leaf', leafId: pane.leafId }
      }),
      { type: 'leaf', leafId: panes[0]!.leafId }
    )
    return {
      id,
      entityId: id,
      kind: 'terminal',
      createdAt: 1,
      customTitle: null,
      color: null,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      terminal: { root, panes }
    } satisfies PublishedWorkspaceLayout['tabs'][number]
  })
  const layout: PublishedWorkspaceLayout = {
    worktreeId: 'hot',
    groups: [],
    tabs,
    editorFiles: [],
    browserTabs: []
  }
  const tracker = createLocalPaneRetirementTracker()
  const holds = {
    held: NO_HELD_TABS,
    keepsTerminalLayout: (id: string) => {
      visits++
      return isTabPaneTreeHeld(id)
    }
  }
  const cache: Record<string, PublishedWorkspaceLayout> = { hot: layout }
  for (const { id } of tabs) {
    cache[id] = { ...layout, worktreeId: id, tabs: [] }
  }
  const keys = Object.keys(cache)
  tracker.noteFrame({
    type: 'snapshot',
    epoch: 'a',
    seq: 1,
    workspaces: keys.map((key) => ({ key, layout: cache[key]! }))
  })
  const state = { ptyIdsByTabId: { 'tab-0': ['old-0-0'] }, tabsByWorktree: {} }
  tracker.observe(cache, keys, holds, state)
  let seq = 1
  function flush(changes: WorkspaceLayoutRecordChanges) {
    visits = 0
    paneReads = 0
    tracker.noteFrame({
      type: 'records',
      epoch: 'a',
      seq: ++seq,
      workspaces: keys.map((key) => ({
        key,
        change: 'records',
        ...(key === 'hot' ? changes : { editorDrafts: { removed: ['a'] } })
      }))
    })
    const retired = tracker.observe(cache, keys, holds, state)
    expect(paneReads).toBe(0)
    return { visits, retired }
  }
  return { tracker, flush, layout, tabs, holds, cache, state }
}

export function terminalRow(
  id: string,
  worktreeId: string,
  sortOrder: number,
  ptyId: string
): TerminalTab {
  return {
    id,
    worktreeId,
    title: id,
    createdAt: 1,
    sortOrder,
    color: null,
    customTitle: null,
    ptyId
  }
}

export function measureAlignedRetirement(
  rowId: string,
  attached: string[],
  candidates: string[],
  live: string[]
) {
  const id = 'tab-0'
  const rows = [terminalRow(id, 'hot', 0, rowId)]
  const reads = { list: 0, copies: 0, candidates: 0, bindingMap: 0, bindings: 0 }
  const list = new Proxy(attached, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        reads.list++
      } else if (key === 'constructor') {
        reads.copies++
      }
      return Reflect.get(target, key, receiver)
    }
  })
  const ids = new Proxy(candidates, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        reads.candidates++
      }
      return Reflect.get(target, key, receiver)
    }
  })
  const bindings: Record<string, string> = {}
  for (const [i, ptyId] of live.entries()) {
    Object.defineProperty(bindings, i, {
      enumerable: true,
      get() {
        reads.bindings++
        return ptyId
      }
    })
  }
  const state = {
    tabsByWorktree: { hot: rows },
    ptyIdsByTabId: { [id]: list },
    terminalLayoutsByTabId: {
      [id]: {
        root: null,
        activeLeafId: null,
        expandedLeafId: null,
        get ptyIdsByLeafId() {
          reads.bindingMap++
          return bindings
        }
      }
    }
  }
  const retired = new Map([['hot', new Map([[id, { rowIndex: 0, ids }]])]])
  return { patch: frameRetiredLocalRowBindingsPatch(state, retired), reads }
}
