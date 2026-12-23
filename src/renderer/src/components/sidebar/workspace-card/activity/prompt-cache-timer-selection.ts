import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'

export type PromptCacheCountdownSelection = {
  startedAt: number
  ttlMs: number
}

function getCacheTimerTabId(key: string): string | null {
  const separator = key.indexOf(':')
  return separator > 0 ? key.slice(0, separator) : null
}

// Index earliest startedAt per tab once per immutable cacheTimerByKey snapshot so N sidebar cards do O(tabs_in_worktree) lookups instead of N full scans.
const earliestStartedAtByTabCache = new WeakMap<
  Record<string, number | null>,
  Map<string, number>
>()

function getEarliestStartedAtByTab(
  cacheTimerByKey: Record<string, number | null>
): Map<string, number> {
  let byTab = earliestStartedAtByTabCache.get(cacheTimerByKey)
  if (byTab) {
    return byTab
  }
  byTab = new Map()
  for (const key in cacheTimerByKey) {
    if (!Object.hasOwn(cacheTimerByKey, key)) {
      continue
    }
    const startedAt = cacheTimerByKey[key]
    if (startedAt == null) {
      continue
    }
    const tabId = getCacheTimerTabId(key)
    if (!tabId) {
      continue
    }
    const prev = byTab.get(tabId)
    if (prev === undefined || startedAt < prev) {
      byTab.set(tabId, startedAt)
    }
  }
  earliestStartedAtByTabCache.set(cacheTimerByKey, byTab)
  return byTab
}

export function getMostUrgentPromptCacheStartedAt(
  tabs: readonly Pick<TerminalTab, 'id'>[] | undefined,
  cacheTimerByKey: Record<string, number | null>
): number | null {
  if (!tabs || tabs.length === 0) {
    return null
  }
  const byTab = getEarliestStartedAtByTab(cacheTimerByKey)
  if (byTab.size === 0) {
    return null
  }
  let oldest: number | null = null
  for (let i = 0; i < tabs.length; i += 1) {
    const startedAt = byTab.get(tabs[i].id)
    if (startedAt !== undefined && (oldest === null || startedAt < oldest)) {
      oldest = startedAt
    }
  }
  return oldest
}

export function getPromptCacheCountdownForPane(
  paneKey: string,
  cacheTimerByKey: Record<string, number | null>,
  ttlMs: number
): PromptCacheCountdownSelection | null {
  if (ttlMs <= 0 || parsePaneKey(paneKey) === null) {
    return null
  }
  const startedAt = cacheTimerByKey[paneKey]
  return startedAt == null ? null : { startedAt, ttlMs }
}
