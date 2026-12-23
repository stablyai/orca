import { useMemo } from 'react'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import { agentListStatusNeedsYou } from '../../../../../shared/agent-status/presentation/agent-list-status'
import type { ThreadParents } from '../../../../../shared/rpc-contract/threads/thread-delegations-params'
import { activityThreadStatusId } from '../../activity/threads/activity-thread-presentation'
import { useOrderHeldWhileEngaged } from '../worktree-list/listing/use-order-hold'
import type { SidebarThread } from './thread-record'

export type ThreadState = 'running' | 'attention' | 'failed'
export type ThreadCounts = Partial<Record<ThreadState, number>>

export type ThreadRow = {
  thread: SidebarThread
  depth: number
  /** Null when it has no thread below it to show. */
  collapsed: boolean | null
  /** The states of every thread a collapsed row hides. */
  hidden?: ThreadCounts
}

type Node = {
  thread: SidebarThread
  parent?: Node
  children: Node[]
  delegatedAt: number
  latest: number
}

/** What a host's delegations name this thread by. */
export function threadId({ saved, paneKey }: SidebarThread): string {
  return saved
    ? (saved.chat ?? toHostSessionPaneKey(saved.pane))
    : (chatPaneKeySessionId(paneKey) ?? toHostSessionPaneKey(paneKey))
}

export function isPendingThread(thread: SidebarThread): boolean {
  return !thread.latestEvent && !thread.currentAgentState && !thread.paneEntry
}

export function threadState(thread: SidebarThread): ThreadState | null {
  if (thread.saved || isPendingThread(thread)) {
    return null
  }
  const status = activityThreadStatusId(thread)
  if (agentListStatusNeedsYou(status)) {
    return 'attention'
  }
  return status === 'failed'
    ? 'failed'
    : status === 'working' || status === 'monitoring'
      ? 'running'
      : null
}

/** Each thread below the listed one that last handed it work, passing over any this list leaves out. */
export function linkThreads(threads: readonly SidebarThread[], parents: ThreadParents): Node[] {
  const nodes = threads.map((thread): Node => {
    const latest = thread.latestTimestamp
    return { thread, children: [], delegatedAt: 0, latest }
  })
  // A live row comes before a closed one of the same chat.
  const byId = new Map(nodes.toReversed().map((node) => [threadId(node.thread), node]))
  for (const node of nodes) {
    const id = threadId(node.thread)
    const seen = new Set([id])
    let link = parents[id]
    while (link && !byId.has(link.id) && !seen.has(link.id)) {
      seen.add(link.id)
      link = parents[link.id]
    }
    const parent = link && byId.get(link.id)
    let top = parent
    while (top && top !== node) {
      top = top.parent
    }
    // Two hosts can name each other's chats, so refuse a loop here too.
    if (parent && !top) {
      node.parent = parent
      node.delegatedAt = parents[id].at
      parent.children.push(node)
    }
  }
  const settle = (node: Node) => {
    for (const child of node.children) {
      settle(child)
      node.latest = Math.max(node.latest, child.latest)
    }
    node.children.sort((a, b) => b.delegatedAt - a.delegatedAt)
  }
  const roots = nodes.filter((node) => !node.parent)
  roots.forEach(settle)
  return roots.sort((a, b) => b.latest - a.latest)
}

function flatten(nodes: readonly Node[]): SidebarThread[] {
  return nodes.flatMap((node) => [node.thread, ...flatten(node.children)])
}

/** A thread and every one listed below it, at any depth. */
export function threadBranch(
  threads: readonly SidebarThread[],
  parents: ThreadParents,
  top: SidebarThread
): SidebarThread[] {
  const find = (nodes: readonly Node[]): Node | undefined => {
    for (const node of nodes) {
      const found = node.thread.paneKey === top.paneKey ? node : find(node.children)
      if (found) {
        return found
      }
    }
    return undefined
  }
  const node = find(linkThreads(threads, parents))
  return node ? flatten([node]) : [top]
}

function countBelow(node: Node, counts: ThreadCounts = {}): ThreadCounts {
  for (const child of node.children) {
    const state = threadState(child.thread)
    if (state) {
      counts[state] = (counts[state] ?? 0) + 1
    }
    countBelow(child, counts)
  }
  return counts
}

export function listThreadRows(
  roots: readonly Node[],
  order: readonly string[],
  isCollapsed: (thread: SidebarThread) => boolean | null
): ThreadRow[] {
  const rank = new Map(order.map((key, index) => [key, index]))
  const rankOf = (node: Node) => rank.get(node.thread.paneKey) ?? 0
  const list = (nodes: readonly Node[], depth: number): ThreadRow[] =>
    nodes
      .toSorted((a, b) => rankOf(a) - rankOf(b))
      .flatMap((node) => {
        const collapsed = node.children.length > 0 ? isCollapsed(node.thread) : null
        const row = { thread: node.thread, depth, collapsed }
        return collapsed
          ? [{ ...row, hidden: countBelow(node) }]
          : [row, ...list(node.children, depth + 1)]
      })
  return list(roots, 0)
}

/** The threads that match, with every one above them. */
export function matchingThreads(
  nodes: readonly Node[],
  matches: (thread: SidebarThread) => boolean
): Node[] {
  return nodes.flatMap((node) => {
    const children = matchingThreads(node.children, matches)
    return children.length > 0 || matches(node.thread) ? [{ ...node, children }] : []
  })
}

const never = () => null

export function useThreadRows(
  threads: readonly SidebarThread[],
  parents: ThreadParents,
  isCollapsed: (thread: SidebarThread) => boolean,
  matches: ((thread: SidebarThread) => boolean) | null
): ThreadRow[] {
  const roots = useMemo(() => linkThreads(threads, parents), [threads, parents])
  const order = useOrderHeldWhileEngaged(
    useMemo(() => flatten(roots).map((thread) => thread.paneKey), [roots]),
    'recent',
    'threads'
  )
  return useMemo(
    () =>
      matches
        ? listThreadRows(matchingThreads(roots, matches), order, never)
        : listThreadRows(roots, order, isCollapsed),
    [roots, order, isCollapsed, matches]
  )
}
