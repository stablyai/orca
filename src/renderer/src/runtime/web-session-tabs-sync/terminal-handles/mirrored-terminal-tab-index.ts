import { useCallback, useSyncExternalStore } from 'react'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '../../native-chat/local-sessions/local-structured-session-owner'
import { sessionTabsFreshnessKey } from '../state'
import { isTerminalSurfaceTab } from '../tab-projection/terminal-surfaces'
import { isWebSessionTabsWorktreeRemovalFrame } from '../tracking/session-tabs-inventory-absence'

type WorktreeTerminalTabs = {
  environmentId: string
  /** Local ids of every terminal tab the latest snapshot published, ready or not. */
  tabIds: ReadonlySet<string>
  /** Live custom CLI agent id by remote PTY id for ready surfaces in this worktree. */
  customCliByPty: ReadonlyMap<string, string>
}

const terminalTabsByWorktree = new Map<string, WorktreeTerminalTabs>()
const customCliByPty = new Map<string, { worktreeKey: string; agentId: string }>()
const customCliListenersByPty = new Map<string, Set<() => void>>()

const NO_TAB_IDS: ReadonlySet<string> = new Set()
const NO_CUSTOM_CLI: ReadonlyMap<string, string> = new Map()
const noopUnsubscribe = (): void => {}

function notifyCustomCliPty(ptyId: string): void {
  const listeners = customCliListenersByPty.get(ptyId)
  if (!listeners) {
    return
  }
  for (const listener of Array.from(listeners)) {
    listener()
  }
}

function reconcileWorktreeCustomCli(
  worktreeKey: string,
  previous: ReadonlyMap<string, string>,
  next: ReadonlyMap<string, string>
): void {
  for (const ptyId of previous.keys()) {
    if (!next.has(ptyId) && customCliByPty.get(ptyId)?.worktreeKey === worktreeKey) {
      customCliByPty.delete(ptyId)
      notifyCustomCliPty(ptyId)
    }
  }
  for (const [ptyId, agentId] of next) {
    const current = customCliByPty.get(ptyId)
    if (current?.agentId === agentId && current.worktreeKey === worktreeKey) {
      continue
    }
    const changed = current?.agentId !== agentId
    customCliByPty.set(ptyId, { worktreeKey, agentId })
    if (changed) {
      notifyCustomCliPty(ptyId)
    }
  }
}

/** Records one snapshot's terminal tabs and returns the tab ids the previous one published. */
export function indexMirroredTerminalTabs(
  environmentId: string,
  snapshot: RuntimeMobileSessionTabsResult
): ReadonlySet<string> {
  const key = sessionTabsFreshnessKey(environmentId, snapshot.worktree)
  const previous = terminalTabsByWorktree.get(key)
  const previousTabIds = previous?.tabIds ?? NO_TAB_IDS
  const previousCustomCli = previous?.customCliByPty ?? NO_CUSTOM_CLI
  if (isWebSessionTabsWorktreeRemovalFrame(snapshot)) {
    terminalTabsByWorktree.delete(key)
    reconcileWorktreeCustomCli(key, previousCustomCli, NO_CUSTOM_CLI)
    return previousTabIds
  }
  const tabIds = new Set<string>()
  const nextCustomCli = new Map<string, string>()
  const trackCustomCli = environmentId !== LOCAL_STRUCTURED_SESSION_OWNER
  for (const tab of snapshot.tabs) {
    if (!isTerminalSurfaceTab(tab)) {
      continue
    }
    tabIds.add(toWebTerminalSurfaceTabId(tab.parentTabId))
    if (trackCustomCli && tab.status === 'ready' && tab.customCliAgentId) {
      nextCustomCli.set(toRemoteRuntimePtyId(tab.terminal, environmentId), tab.customCliAgentId)
    }
  }
  terminalTabsByWorktree.set(key, { environmentId, tabIds, customCliByPty: nextCustomCli })
  reconcileWorktreeCustomCli(key, previousCustomCli, nextCustomCli)
  return previousTabIds
}

function getMirroredCustomCliAgentId(ptyId: string | null | undefined): string | undefined {
  return ptyId ? customCliByPty.get(ptyId)?.agentId : undefined
}

function subscribeMirroredCustomCliAgentId(ptyId: string, listener: () => void): () => void {
  let listeners = customCliListenersByPty.get(ptyId)
  if (!listeners) {
    listeners = new Set()
    customCliListenersByPty.set(ptyId, listeners)
  }
  listeners.add(listener)
  return () => {
    const active = customCliListenersByPty.get(ptyId)
    if (!active) {
      return
    }
    active.delete(listener)
    if (active.size === 0) {
      customCliListenersByPty.delete(ptyId)
    }
  }
}

export function useMirroredCustomCliAgentId(ptyId: string | null | undefined): string | undefined {
  const subscribe = useCallback(
    (listener: () => void) =>
      ptyId ? subscribeMirroredCustomCliAgentId(ptyId, listener) : noopUnsubscribe,
    [ptyId]
  )
  const getSnapshot = useCallback(() => getMirroredCustomCliAgentId(ptyId), [ptyId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function forgetMirroredTerminalTabs(environmentId: string, worktreeId?: string): void {
  if (worktreeId !== undefined) {
    const key = sessionTabsFreshnessKey(environmentId, worktreeId)
    const entry = terminalTabsByWorktree.get(key)
    if (entry) {
      terminalTabsByWorktree.delete(key)
      reconcileWorktreeCustomCli(key, entry.customCliByPty, NO_CUSTOM_CLI)
    }
    return
  }
  for (const [key, entry] of terminalTabsByWorktree) {
    if (entry.environmentId === environmentId) {
      terminalTabsByWorktree.delete(key)
      reconcileWorktreeCustomCli(key, entry.customCliByPty, NO_CUSTOM_CLI)
    }
  }
}

export function resetMirroredTerminalTabsForTests(): void {
  terminalTabsByWorktree.clear()
  const clearedPtyIds = [...customCliByPty.keys()]
  customCliByPty.clear()
  for (const ptyId of clearedPtyIds) {
    notifyCustomCliPty(ptyId)
  }
  customCliListenersByPty.clear()
}
