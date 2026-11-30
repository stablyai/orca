import { create } from 'zustand'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  chatTabLayoutsSchema,
  chatTabPaneIds,
  mapChatTabPane,
  projectChatTabLayouts,
  pruneChatTabPane,
  shareChatTabGroup,
  type ChatPaneDirection,
  type ChatTabPane
} from './chat-tab-layout'

const STORAGE_KEY = 'orca.chat-tab-layouts.v1'
const EMPTY: ChatTabPane[] = []
type ChatTabLayouts = Record<string, ChatTabPane[]>

function readChatTabLayouts(): ChatTabLayouts {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    const result = chatTabLayoutsSchema.safeParse(saved)
    return result.success ? result.data : {}
  } catch {
    return {}
  }
}

const useChatTabLayoutState = create<{ layouts: ChatTabLayouts }>(() => ({
  layouts: readChatTabLayouts()
}))

export function useChatTabLayouts(worktreeId: string): readonly ChatTabPane[] {
  return useChatTabLayoutState((state) => state.layouts[worktreeId] ?? EMPTY)
}

export function getChatTabLayouts(worktreeId: string): readonly ChatTabPane[] {
  return useChatTabLayoutState.getState().layouts[worktreeId] ?? EMPTY
}

function updateChatTabLayouts(
  worktreeId: string,
  update: (current: readonly ChatTabPane[]) => readonly ChatTabPane[]
): boolean {
  const { layouts } = useChatTabLayoutState.getState()
  const current = layouts[worktreeId] ?? EMPTY
  const next = update(current)
  if (
    next === current ||
    (next.length === current.length && next.every((p, i) => p === current[i]))
  ) {
    return false
  }
  const saved = { ...layouts }
  if (next.length > 0) {
    saved[worktreeId] = [...next]
  } else {
    delete saved[worktreeId]
  }
  useChatTabLayoutState.setState({ layouts: saved })
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved))
  } catch {
    // The open window keeps its pane layout even when storage cannot be written.
  }
  return true
}

export function addChatTabPane(
  worktreeId: string,
  tabs: readonly Tab[],
  sourceTab: Tab,
  addedTab: Tab,
  direction: ChatPaneDirection
): boolean {
  if (!shareChatTabGroup(sourceTab, addedTab)) {
    return false
  }
  return updateChatTabLayouts(worktreeId, (current) => {
    const projection = projectChatTabLayouts(current, tabs)
    if (projection.rootByTabId.has(addedTab.id) || sourceTab.id === addedTab.id) {
      return current
    }
    const root = projection.rootByTabId.get(sourceTab.id)
    const visibleLayout = root === undefined ? undefined : projection.panesByRoot.get(root)
    const split: ChatTabPane = {
      type: 'split',
      id: createBrowserUuid(),
      direction,
      first: { type: 'leaf', tabId: sourceTab.id },
      second: { type: 'leaf', tabId: addedTab.id },
      ratio: 0.5
    }
    if (!visibleLayout) {
      const others = current.flatMap((node) => {
        const pruned = pruneChatTabPane(node, (id) => id !== sourceTab.id)
        return pruned?.type === 'split' ? [pruned] : []
      })
      return [...others, split]
    }
    const index = current.findIndex((node) => chatTabPaneIds(node).includes(sourceTab.id))
    const next = mapChatTabPane(visibleLayout, (node) =>
      node.type === 'leaf' && node.tabId === sourceTab.id ? split : node
    )
    return current.map((node, i) => (i === index ? next : node))
  })
}

export function resizeChatTabPane(worktreeId: string, id: string, ratio: number): void {
  updateChatTabLayouts(worktreeId, (current) =>
    current.map((pane) =>
      mapChatTabPane(pane, (node) =>
        node.type === 'split' && node.id === id ? { ...node, ratio } : node
      )
    )
  )
}

export function removeClosedChatTabPanes(worktreeId: string, closed: ReadonlySet<string>): void {
  updateChatTabLayouts(worktreeId, (current) =>
    current.flatMap((node) => {
      const pruned = pruneChatTabPane(node, (id) => !closed.has(id))
      return pruned?.type === 'split' ? [pruned] : []
    })
  )
}
