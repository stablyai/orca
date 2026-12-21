import { recordTabWasClosed } from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import { recordDraft } from '../../record-transitions/keyed-record-transitions'
import { sleepingAgentRecordIndex } from '../../terminals/sleep/sleeping-agent-record-index'
import type { AppState } from '../../types'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { PublishedClosedTab } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  MutableWorkspaceLayoutCache,
  WorkspaceLayoutCachePrevious
} from '../workspace-layout-cache'

function frameClosedTerminalTabsPatch(
  state: AppState,
  cache: MutableWorkspaceLayoutCache,
  confirmed: ReadonlyMap<string, ReadonlyMap<string, number>>,
  pending: ReadonlySet<string>
): Partial<AppState> {
  const closed = recordDraft(state.closedTerminalTabTombstonesByTabId)
  const candidates = new Set<string>()
  for (const key of pending) {
    const layout = cache.get(key)
    if (!layout) {
      continue
    }
    for (const [tabId, closedAt] of confirmed.get(key) ?? []) {
      const close = layout.closedTerminalTabs?.[tabId]
      if (!close || close.closedAt !== closedAt || isLive(cache, tabId, close)) {
        continue
      }
      candidates.add(tabId)
      const next = { closedAt, reason: close.reason, worktreeId: layout.worktreeId }
      if (!sameJson(closed.get(tabId), next)) {
        closed.set(tabId, next)
      }
    }
  }

  const sleeping = recordDraft(state.sleepingAgentSessionsByPaneKey)
  for (const tabId of candidates) {
    for (const [paneKey, record] of sleepingAgentRecordIndex.tabEntries(
      state.sleepingAgentSessionsByPaneKey,
      tabId
    )) {
      if (recordTabWasClosed(record, closed.view())) {
        sleeping.delete(paneKey)
      }
    }
  }
  return {
    ...(closed.view() !== state.closedTerminalTabTombstonesByTabId
      ? { closedTerminalTabTombstonesByTabId: closed.finish() }
      : {}),
    ...(sleeping.view() !== state.sleepingAgentSessionsByPaneKey
      ? { sleepingAgentSessionsByPaneKey: sleeping.finish() }
      : {})
  }
}

function isUserClose(close: PublishedClosedTab): boolean {
  return (close.reason ?? 'user') === 'user'
}

function isLive(
  cache: MutableWorkspaceLayoutCache,
  tabId: string,
  close: PublishedClosedTab
): boolean {
  return close.liveInLayout === true || cache.workspacesWithTabEntity(tabId).length > 0
}

export function createFrameClosedTerminalTabs(cache: MutableWorkspaceLayoutCache) {
  const confirmed = new Map<string, Map<string, number>>()
  const pending = new Set<string>()
  return {
    noteFrame(frame: WorkspaceLayoutChangeFrame, previous: WorkspaceLayoutCachePrevious) {
      // Reconnect reasserts the same records even when the cache reused its previous snapshot.
      if (frame.type === 'snapshot') {
        for (const { key, layout } of frame.workspaces) {
          if (layout.closedTerminalTabs) {
            pending.add(key)
          }
        }
      }
      for (const [key, prior] of previous) {
        const records = cache.get(key)?.closedTerminalTabs
        if (prior?.closedTerminalTabs === records) {
          continue
        }
        const accepted = confirmed.get(key) ?? new Map<string, number>()
        for (const tabId of accepted.keys()) {
          if (!records || !Object.hasOwn(records, tabId)) {
            accepted.delete(tabId)
          }
        }
        for (const [tabId, close] of Object.entries(records ?? {})) {
          if (!isUserClose(close) || isLive(cache, tabId, close)) {
            accepted.delete(tabId)
          } else if (prior?.closedTerminalTabs?.[tabId]?.closedAt !== close.closedAt) {
            accepted.set(tabId, close.closedAt)
          }
        }
        if (accepted.size > 0) {
          confirmed.set(key, accepted)
          pending.add(key)
        } else {
          confirmed.delete(key)
        }
      }
    },
    /** The frame's close patch, once; empty when no frame changed a close record. */
    take(before: AppState): Partial<AppState> {
      if (pending.size === 0) {
        return {}
      }
      const patch = frameClosedTerminalTabsPatch(before, cache, confirmed, pending)
      pending.clear()
      return patch
    }
  }
}
