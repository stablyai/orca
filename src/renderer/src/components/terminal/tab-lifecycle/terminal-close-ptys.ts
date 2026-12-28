import type { AppState } from '@/store/types'
import { collectPtyIdsForTab } from '@/store/terminals/retirement/terminal-tab-retirement'
import { getTerminalNoticeLifetime } from '@/store/terminals/retirement/terminal-notice-lifetime'
import {
  terminalTreeHasLeaf,
  type TerminalCloseMatch
} from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'

// A replacement or split can arrive after main admitted the stop but before this window acts.
export function matchesTerminalClose(
  state: AppState,
  tabId: string,
  expected?: TerminalCloseMatch,
  leafId?: string
): boolean {
  if (!expected) {
    return true
  }
  const tab = state.tabsByWorktree[expected.worktreeId]?.find((row) => row.id === tabId)
  const incarnationId = expected.ptyId && getTerminalNoticeLifetime(expected.ptyId)?.incarnationId
  if (
    !tab ||
    (incarnationId && expected.incarnationId && incarnationId !== expected.incarnationId)
  ) {
    return false
  }
  const layout = state.terminalLayoutsByTabId[tabId]
  if (expected.ptyId === null) {
    if (
      layout?.ptyIdsByLeafId?.[expected.leafId] ||
      !terminalTreeHasLeaf(layout?.root, expected.leafId)
    ) {
      return false
    }
    const ptys = collectPtyIdsForTab(state, tabId, tab.ptyId)
    if (leafId === undefined) {
      return layout?.root?.type === 'leaf' && ptys.length === 0
    }
    const bound = new Set(Object.values(layout?.ptyIdsByLeafId ?? {}))
    return leafId === expected.leafId && ptys.every((ptyId) => bound.has(ptyId))
  }
  const bound = layout?.ptyIdsByLeafId?.[expected.leafId] === expected.ptyId
  const live = state.ptyIdsByTabId[tabId]?.includes(expected.ptyId)
  const deferred = expected.dormant && state.deferredSshSessionIdsByTabId[tabId] === expected.ptyId
  if (expected.dormant && !deferred && (live || tab.ptyId === expected.ptyId)) {
    return false
  }
  if (leafId !== undefined) {
    return expected.leafId === leafId && bound
  }
  if (!bound && !live && !deferred) {
    return false
  }
  const root = layout?.root
  if (root && (root.type !== 'leaf' || root.leafId !== expected.leafId)) {
    return false
  }
  const ptys = collectPtyIdsForTab(state, tabId, tab.ptyId)
  return ptys.length === 1 && ptys[0] === expected.ptyId
}

/** Bound remote probe waits, then prompt: silence is unknown and must not authorize killing work (#10142). */
export const RUNNING_CLOSE_PROBE_TIMEOUT_MS = 4_000

/** Union liveness and layout PTYs because layout binds first during mount; stale handles fail open. */
export function collectTabPtyIds(
  state: Pick<AppState, 'ptyIdsByTabId' | 'terminalLayoutsByTabId'>,
  terminalTabId: string
): string[] {
  const ptyIds = new Set<string>()
  for (const ptyId of state.ptyIdsByTabId?.[terminalTabId] ?? []) {
    if (ptyId) {
      ptyIds.add(ptyId)
    }
  }
  const ptyIdsByLeafId = state.terminalLayoutsByTabId?.[terminalTabId]?.ptyIdsByLeafId ?? {}
  for (const ptyId of Object.values(ptyIdsByLeafId)) {
    if (typeof ptyId === 'string' && ptyId) {
      ptyIds.add(ptyId)
    }
  }
  return [...ptyIds]
}
