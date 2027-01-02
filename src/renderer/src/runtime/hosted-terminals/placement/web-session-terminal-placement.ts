import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId,
  toWebTerminalSurfaceTabId
} from '#shared/workspace-layout/terminal-surface-id'

// Client-created group IDs are unknown to host, so pending host-tab placements own destination. Consume on materialization or later user drags can be yanked back.
const groupByPendingHostTabId = new Map<string, string>()
const MAX_PENDING_TERMINAL_PLACEMENTS = 128

let userMoveSeq = 0
const lastUserMoveSeqByTab = new Map<string, number>()
const MAX_USER_MOVED_TERMINAL_TABS = 256

/** Create RPCs may return a surface id (`parent::leaf`); snapshots key terminals by the parent. */
export function webTerminalPlacementParentTabId(hostTabId: string): string {
  const separator = hostTabId.indexOf('::')
  return separator === -1 ? hostTabId : hostTabId.slice(0, separator)
}

/** This client's id for the tab a create RPC returned. */
export function webTerminalMirroredTabId(hostTabId: string): string {
  return toWebTerminalSurfaceTabId(webTerminalPlacementParentTabId(hostTabId))
}

function hostTabKey(environmentId: string, worktreeId: string, hostTabId: string): string {
  return `${environmentId}\0${worktreeId}\0${hostTabId}`
}

function userMovedTabKey(worktreeId: string, hostTabId: string): string {
  return `${worktreeId}\0${hostTabId}`
}

export function currentWebSessionTerminalUserMoveSeq(): number {
  return userMoveSeq
}

export function noteWebSessionTerminalUserMove(worktreeId: string, unifiedTabId: string): void {
  if (!isWebTerminalSurfaceTabId(unifiedTabId)) {
    return
  }
  const hostTabId = webTerminalPlacementParentTabId(toHostSessionTabId(unifiedTabId))
  const key = userMovedTabKey(worktreeId, hostTabId)
  lastUserMoveSeqByTab.delete(key)
  lastUserMoveSeqByTab.set(key, ++userMoveSeq)
  if (lastUserMoveSeqByTab.size > MAX_USER_MOVED_TERMINAL_TABS) {
    const oldest = lastUserMoveSeqByTab.keys().next().value
    if (oldest !== undefined) {
      lastUserMoveSeqByTab.delete(oldest)
    }
  }
  if (groupByPendingHostTabId.size > 0) {
    const suffix = `\0${worktreeId}\0${hostTabId}`
    for (const pendingKey of groupByPendingHostTabId.keys()) {
      if (pendingKey.endsWith(suffix)) {
        groupByPendingHostTabId.delete(pendingKey)
      }
    }
  }
}

export function hasWebSessionTerminalUserMovedSince(args: {
  worktreeId: string
  hostTabId: string
  sinceSeq: number
}): boolean {
  const key = userMovedTabKey(args.worktreeId, webTerminalPlacementParentTabId(args.hostTabId))
  return (lastUserMoveSeqByTab.get(key) ?? 0) > args.sinceSeq
}

export function recordWebSessionTerminalPlacement(args: {
  environmentId: string
  worktreeId: string
  hostTabId: string
  groupId: string
}): void {
  const key = hostTabKey(args.environmentId, args.worktreeId, args.hostTabId)
  if (
    !groupByPendingHostTabId.has(key) &&
    groupByPendingHostTabId.size >= MAX_PENDING_TERMINAL_PLACEMENTS
  ) {
    const oldest = groupByPendingHostTabId.keys().next().value
    if (oldest !== undefined) {
      groupByPendingHostTabId.delete(oldest)
    }
  }
  groupByPendingHostTabId.set(key, args.groupId)
}

export function peekWebSessionTerminalPlacementGroup(args: {
  environmentId: string
  worktreeId: string
  hostTabId: string
}): string | undefined {
  return groupByPendingHostTabId.get(
    hostTabKey(args.environmentId, args.worktreeId, args.hostTabId)
  )
}

export function forgetWebSessionTerminalPlacement(args: {
  environmentId: string
  worktreeId: string
  hostTabId: string
}): void {
  groupByPendingHostTabId.delete(hostTabKey(args.environmentId, args.worktreeId, args.hostTabId))
}

export function clearWebSessionTerminalPlacementsForWorktree(
  environmentId: string,
  worktreeId: string
): void {
  const prefix = `${environmentId}\0${worktreeId}\0`
  for (const key of groupByPendingHostTabId.keys()) {
    if (key.startsWith(prefix)) {
      groupByPendingHostTabId.delete(key)
    }
  }
  const movedPrefix = `${worktreeId}\0`
  for (const key of lastUserMoveSeqByTab.keys()) {
    if (key.startsWith(movedPrefix)) {
      lastUserMoveSeqByTab.delete(key)
    }
  }
}

export function clearWebSessionTerminalPlacementsForEnvironment(environmentId: string): void {
  const prefix = `${environmentId}\0`
  for (const key of groupByPendingHostTabId.keys()) {
    if (key.startsWith(prefix)) {
      groupByPendingHostTabId.delete(key)
    }
  }
}
