import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AiVaultTitleRequest } from './ai-vault-tab-title-requests'
import { aiVaultTitleRequestKey, supportsSessionTitleRefresh } from './ai-vault-tab-title-freshness'
import { shownOwningPaneTitleKey } from './ai-vault-owning-pane-title'

/** Some agents put changing progress in their title, so these scans are paced per session. */
export const LIVE_TITLE_SCAN_INTERVAL_MS = 5_000

/** Sessions whose pane was retitled without a store write since their last scan. */
export function createLiveTitleScans() {
  const retitled = new Set<string>()
  const scannedTitleKeys = new Map<string, string | null>()
  return {
    has: (key: string): boolean => retitled.has(key),
    /** Returns whether any session newly needs a scan. */
    noteRetitledTabs(
      tabIds: ReadonlySet<string>,
      state: AppState,
      statuses: RuntimeStatuses,
      requestsByTabId: ReadonlyMap<string, AiVaultTitleRequest>
    ): boolean {
      const before = retitled.size
      for (const tabId of tabIds) {
        const request = requestsByTabId.get(tabId)
        if (!request?.refresh || !supportsSessionTitleRefresh(statuses, request)) {
          continue
        }
        const key = aiVaultTitleRequestKey(request)
        if (retitled.has(key)) {
          continue
        }
        const shown = shownOwningPaneTitleKey(state, request)
        if (shown !== null && shown !== scannedTitleKeys.get(key)) {
          retitled.add(key)
        }
      }
      return retitled.size > before
    },
    markScanned(key: string, request: AiVaultTitleRequest, state: AppState): void {
      retitled.delete(key)
      scannedTitleKeys.set(key, shownOwningPaneTitleKey(state, request))
    },
    retain(keys: { has: (key: string) => boolean }): void {
      for (const kept of [retitled, scannedTitleKeys]) {
        for (const key of kept.keys()) {
          if (!keys.has(key)) {
            kept.delete(key)
          }
        }
      }
    }
  }
}

/** When to run again: a full pass once any session's refresh is due, else a retitled-only one. */
export function nextTitlePass(
  requests: AiVaultTitleRequest[],
  lastAttemptAt: ReadonlyMap<string, number>,
  retitled: { has: (key: string) => boolean },
  refreshInterval: (request: AiVaultTitleRequest) => number
): { full: boolean; delay: number } | null {
  const now = Date.now()
  let fullAt = Infinity
  let retitledAt = Infinity
  for (const request of requests) {
    const key = aiVaultTitleRequestKey(request)
    const last = lastAttemptAt.get(key) ?? now
    fullAt = Math.min(fullAt, last + refreshInterval(request))
    if (retitled.has(key)) {
      retitledAt = Math.min(retitledAt, last + LIVE_TITLE_SCAN_INTERVAL_MS)
    }
  }
  const nextAt = Math.min(fullAt, retitledAt)
  return nextAt === Infinity
    ? null
    : { full: fullAt <= retitledAt, delay: Math.max(0, nextAt - now) }
}
