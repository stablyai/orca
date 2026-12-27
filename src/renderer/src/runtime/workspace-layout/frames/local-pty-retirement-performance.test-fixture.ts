import { expect, onTestFinished } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordChanges } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type {
  TerminalPaneLayoutNode,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'
import { NO_HELD_TABS } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { holdTabPaneTree, isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'
import { createLocalPaneRetirementTracker } from './workspace-layout-frame-builds'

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
  const layout = { worktreeId: 'hot', groups: [], tabs, editorFiles: [], browserTabs: [] }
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
  tracker.reset('a')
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
export function terminalRow(id: string, key: string, order: number, ptyId: string): TerminalTab {
  return {
    id,
    worktreeId: key,
    title: id,
    createdAt: 1,
    sortOrder: order,
    color: null,
    customTitle: null,
    ptyId
  }
}
export function countReads<T>(values: T[], read: () => void, copy?: () => void): T[] {
  return new Proxy(values, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        read()
      } else if (key === 'constructor') {
        copy?.()
      }
      return Reflect.get(target, key, receiver)
    }
  })
}
export function counted<T>(value: T, read: () => void) {
  return {
    enumerable: true,
    get() {
      read()
      return value
    }
  }
}
export function hold(id: string) {
  const release = holdTabPaneTree(id)
  onTestFinished(release)
  return release
}
