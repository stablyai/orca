import { useMemo } from 'react'
import { create } from 'zustand'
import { useAppStore } from '@/store'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { resolveStructuredAgentSessionOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isStructuredTab } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  chatTabGroupKey,
  chatTabLayoutsSchema,
  chatTabPaneIds,
  mapChatTabPane,
  projectChatTabLayouts,
  pruneChatTabPane,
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

export function useChatTabProjection(worktreeId: string, tabs: readonly Tab[]) {
  const layouts = useChatTabLayoutState((state) => state.layouts[worktreeId] ?? EMPTY)
  const needsOwner = layouts.length > 0 && tabs.some(needsWorkspaceOwner)
  const host = useAppStore((state) =>
    needsOwner ? resolveStructuredAgentSessionOwner(state, worktreeId) : null
  )
  return useMemo(() => projectChatTabLayouts(layouts, tabs, host), [layouts, tabs, host])
}

export function readChatTabProjection(
  worktreeId: string,
  tabs: readonly Tab[],
  state?: WorktreeRuntimeOwnerState
) {
  const layouts = useChatTabLayoutState.getState().layouts[worktreeId] ?? EMPTY
  const host =
    layouts.length > 0 && tabs.some(needsWorkspaceOwner)
      ? resolveStructuredAgentSessionOwner(state ?? useAppStore.getState(), worktreeId)
      : null
  return projectChatTabLayouts(layouts, tabs, host)
}

function needsWorkspaceOwner(tab: Tab): boolean {
  return isStructuredTab(tab) && tab.executionHostId === undefined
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
  direction: ChatPaneDirection,
  state: WorktreeRuntimeOwnerState
): boolean {
  const host = tabs.some(needsWorkspaceOwner)
    ? resolveStructuredAgentSessionOwner(state, worktreeId)
    : null
  const group = chatTabGroupKey(sourceTab, host)
  if (group === null || group !== chatTabGroupKey(addedTab, host)) {
    return false
  }
  return updateChatTabLayouts(worktreeId, (current) => {
    const projection = projectChatTabLayouts(current, tabs, host)
    if (projection.rootByTabId.has(addedTab.id) || sourceTab.id === addedTab.id) {
      return current
    }
    const split: ChatTabPane = {
      type: 'split',
      id: createBrowserUuid(),
      direction,
      first: { type: 'leaf', tabId: sourceTab.id },
      second: { type: 'leaf', tabId: addedTab.id },
      ratio: 0.5
    }
    if (!projection.rootByTabId.has(sourceTab.id)) {
      const others = current.flatMap((node) => {
        const pruned = pruneChatTabPane(node, (id) => id !== sourceTab.id)
        return pruned?.type === 'split' ? [pruned] : []
      })
      return [...others, split]
    }
    const index = current.findIndex((node) => chatTabPaneIds(node).includes(sourceTab.id))
    return current.map((layout, i) =>
      i === index
        ? mapChatTabPane(layout, (node) =>
            node.type === 'leaf' && node.tabId === sourceTab.id ? split : node
          )
        : layout
    )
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
