import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { chatPaneKeySessionId } from '../../../../../../shared/agent-session/view/chat-pane-address'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { mainAgentDoneAt } from '../../../../../../shared/agent-status/lifecycle/main-agent-status'
import type { PromptCacheTimerEntry } from '@/store/terminals/prompt-cache-timer'

export type PromptCacheCountdownSelection = {
  startedAt: number
  ttlMs: number
}

/** When a Claude chat's last turn ended; terminal panes keep their own start in `cacheTimerByKey`. */
export function getChatPromptCacheStartedAt(entry: AgentStatusEntry | undefined): number | null {
  if (
    entry?.agentType !== 'claude' ||
    chatPaneKeySessionId(entry.paneKey) === null ||
    // An opened chat that has not run a turn yet has nothing cached.
    entry.sessionBoundary ||
    // A rejected launch publishes a done row before any conversation exists.
    (entry.mainAgent?.outcome === 'failure' && !entry.prompt && !entry.lastAssistantMessage)
  ) {
    return null
  }
  return mainAgentDoneAt(entry) ?? null
}

export function getMostUrgentChatPromptCacheStartedAt(
  rows: readonly Pick<DashboardAgentRow, 'entry'>[]
): number | null {
  let oldest: number | null = null
  for (const { entry } of rows) {
    const startedAt = getChatPromptCacheStartedAt(entry)
    if (startedAt !== null && (oldest === null || startedAt < oldest)) {
      oldest = startedAt
    }
  }
  return oldest
}

function getCacheTimerTabId(key: string): string | null {
  const separator = key.indexOf(':')
  return separator > 0 ? key.slice(0, separator) : null
}

// Index earliest startedAt per tab once per immutable cacheTimerByKey snapshot so N sidebar cards do O(tabs_in_worktree) lookups instead of N full scans.
const earliestStartedAtByTabCache = new WeakMap<
  Record<string, PromptCacheTimerEntry | null>,
  Map<string, number>
>()

function getEarliestStartedAtByTab(
  cacheTimerByKey: Record<string, PromptCacheTimerEntry | null>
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
    if (typeof startedAt !== 'number') {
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
  cacheTimerByKey: Record<string, PromptCacheTimerEntry | null>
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
  cacheTimerByKey: Record<string, PromptCacheTimerEntry | null>,
  ttlMs: number
): PromptCacheCountdownSelection | null {
  if (ttlMs <= 0 || parsePaneKey(paneKey) === null) {
    return null
  }
  const startedAt = cacheTimerByKey[paneKey]
  return typeof startedAt === 'number' ? { startedAt, ttlMs } : null
}
