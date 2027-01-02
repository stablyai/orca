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
const pendingUserMovesByTab = new Map<string, Set<symbol>>()
const pendingUserMoveWaitersByTab = new Map<string, Set<() => void>>()
const WAIT_FOR_PENDING_USER_MOVE_TIMEOUT_MS = 15_000

type PendingWebSessionTerminalUserMove = {
  commit: () => void
  cancel: () => void
}

const noop = (): void => {}
const NOOP_PENDING_USER_MOVE: PendingWebSessionTerminalUserMove = Object.freeze({
  commit: noop,
  cancel: noop
})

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

function wakePendingUserMoveWaiters(key: string): void {
  const waiters = pendingUserMoveWaitersByTab.get(key)
  if (!waiters) {
    return
  }
  pendingUserMoveWaitersByTab.delete(key)
  for (const wake of waiters) {
    wake()
  }
}

function removePendingUserMove(key: string, token: symbol): boolean {
  const tokens = pendingUserMovesByTab.get(key)
  if (!tokens?.delete(token)) {
    return false
  }
  if (tokens.size === 0) {
    pendingUserMovesByTab.delete(key)
  }
  return true
}

function recordCommittedUserMove(worktreeId: string, hostTabId: string): void {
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
  wakePendingUserMoveWaiters(key)
}

export function currentWebSessionTerminalUserMoveSeq(): number {
  return userMoveSeq
}

export function noteWebSessionTerminalUserMove(worktreeId: string, unifiedTabId: string): void {
  if (!isWebTerminalSurfaceTabId(unifiedTabId)) {
    return
  }
  recordCommittedUserMove(
    worktreeId,
    webTerminalPlacementParentTabId(toHostSessionTabId(unifiedTabId))
  )
}

/** Pause pending placement while an async owner move is in flight; commit on apply, cancel on refusal. */
export function beginWebSessionTerminalUserMove(
  worktreeId: string,
  unifiedTabId: string
): PendingWebSessionTerminalUserMove {
  if (!isWebTerminalSurfaceTabId(unifiedTabId)) {
    return NOOP_PENDING_USER_MOVE
  }
  const hostTabId = webTerminalPlacementParentTabId(toHostSessionTabId(unifiedTabId))
  const key = userMovedTabKey(worktreeId, hostTabId)
  const token = Symbol()
  let tokens = pendingUserMovesByTab.get(key)
  if (!tokens) {
    tokens = new Set()
    pendingUserMovesByTab.set(key, tokens)
  }
  tokens.add(token)
  return {
    commit: () => {
      if (!removePendingUserMove(key, token)) {
        return
      }
      recordCommittedUserMove(worktreeId, hostTabId)
    },
    cancel: () => {
      if (!removePendingUserMove(key, token)) {
        return
      }
      if (!pendingUserMovesByTab.has(key)) {
        wakePendingUserMoveWaiters(key)
      }
    }
  }
}

export function hasPendingWebSessionTerminalUserMove(args: {
  worktreeId: string
  hostTabId: string
}): boolean {
  if (pendingUserMovesByTab.size === 0) {
    return false
  }
  return pendingUserMovesByTab.has(
    userMovedTabKey(args.worktreeId, webTerminalPlacementParentTabId(args.hostTabId))
  )
}

export async function waitForPendingWebSessionTerminalUserMoves(args: {
  worktreeId: string
  hostTabId: string
  sinceSeq?: number
}): Promise<boolean> {
  if (pendingUserMovesByTab.size === 0) {
    return true
  }
  const key = userMovedTabKey(args.worktreeId, webTerminalPlacementParentTabId(args.hostTabId))
  const deadline = Date.now() + WAIT_FOR_PENDING_USER_MOVE_TIMEOUT_MS
  while (pendingUserMovesByTab.has(key)) {
    if (args.sinceSeq !== undefined && (lastUserMoveSeqByTab.get(key) ?? 0) > args.sinceSeq) {
      return true
    }
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      return false
    }
    const waiters = pendingUserMoveWaitersByTab.get(key) ?? new Set<() => void>()
    pendingUserMoveWaitersByTab.set(key, waiters)
    let timer: ReturnType<typeof setTimeout> | undefined
    let onWake!: () => void
    try {
      await new Promise<void>((resolve) => {
        onWake = resolve
        waiters.add(onWake)
        timer = setTimeout(resolve, remainingMs)
      })
    } finally {
      clearTimeout(timer)
      waiters.delete(onWake)
      if (pendingUserMoveWaitersByTab.get(key) === waiters && waiters.size === 0) {
        pendingUserMoveWaitersByTab.delete(key)
      }
    }
  }
  return true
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
  const groupId = groupByPendingHostTabId.get(
    hostTabKey(args.environmentId, args.worktreeId, args.hostTabId)
  )
  if (groupId === undefined) {
    return undefined
  }
  if (
    pendingUserMovesByTab.size > 0 &&
    pendingUserMovesByTab.has(
      userMovedTabKey(args.worktreeId, webTerminalPlacementParentTabId(args.hostTabId))
    )
  ) {
    return undefined
  }
  return groupId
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
  if (pendingUserMovesByTab.size > 0) {
    for (const key of pendingUserMovesByTab.keys()) {
      if (key.startsWith(movedPrefix)) {
        pendingUserMovesByTab.delete(key)
      }
    }
  }
  if (pendingUserMoveWaitersByTab.size > 0) {
    for (const key of pendingUserMoveWaitersByTab.keys()) {
      if (key.startsWith(movedPrefix)) {
        wakePendingUserMoveWaiters(key)
      }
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
