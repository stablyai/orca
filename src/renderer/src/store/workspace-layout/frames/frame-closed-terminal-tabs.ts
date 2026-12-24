import { recordTabWasClosed } from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import { recordDraft } from '../../record-transitions/keyed-record-transitions'
import { sleepingAgentRecordIndex } from '../../terminals/sleep/sleeping-agent-record-index'
import {
  omitClosedTabRecords,
  type ClosedTabRecords
} from '../../terminals/retirement/closed-tab-record-omission'
import type { AppState } from '../../types'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceLayoutCache, WorkspaceLayoutCachePrevious } from '../workspace-layout-cache'
import { shownOutside } from './frame-records-shown-outside'

/** Main's close records are authoritative and retire the closed tabs' sleeping records; pty-exit ones are skipped, as a window never records them. */
function frameClosedTerminalTabsPatch(
  state: AppState,
  cache: WorkspaceLayoutCache,
  keys: Iterable<string>
): Partial<AppState> {
  const closed = recordDraft(state.closedTerminalTabTombstonesByTabId)
  const candidates = new Set<string>()
  for (const key of keys) {
    const layout = cache[key]
    if (!layout) {
      continue
    }
    for (const [tabId, close] of Object.entries(layout.closedTerminalTabs ?? {})) {
      if (close.reason === 'pty-exit') {
        continue
      }
      candidates.add(tabId)
      const next = { ...close, worktreeId: layout.worktreeId }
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

/** Only main's close record proves a close: a tab a frame leaves out may be in another window or come back. */
function closedTabRecordsPatch(
  state: AppState,
  cache: WorkspaceLayoutCache,
  keys: Iterable<string>
): Partial<ClosedTabRecords> {
  const closedIds = new Set<string>()
  // A pane can leave a tab in the same flush that closes it; its records transfer after this patch.
  const shownLeafIds = new Set<string>()
  for (const key of keys) {
    for (const tabId of Object.keys(cache[key]?.closedTerminalTabs ?? {})) {
      closedIds.add(tabId)
    }
    for (const tab of cache[key]?.tabs ?? []) {
      tab.terminal?.panes.forEach(({ leafId }) => shownLeafIds.add(leafId))
    }
  }
  const shown = shownOutside(state.tabsByWorktree, [])
  for (const tabId of closedIds) {
    if (shown(tabId)) {
      closedIds.delete(tabId)
    }
  }
  if (closedIds.size === 0) {
    return {}
  }
  // Completion markers stay: removing one elsewhere dismisses its notification, which needs the marker.
  const { unreadAgentCompletionPanes: _markers, ...kept } = omitClosedTabRecords(
    state,
    closedIds,
    shownLeafIds
  )
  return Object.fromEntries(
    Object.entries(kept).filter(([field, record]) => !Object.is(record, Reflect.get(state, field)))
  )
}

export function createFrameClosedTerminalTabs() {
  const pending = new Set<string>()
  return {
    noteFrame(
      frame: WorkspaceLayoutChangeFrame,
      previous: WorkspaceLayoutCachePrevious,
      after: WorkspaceLayoutCache
    ) {
      // Reconnect reasserts the same records even when the cache reused its previous snapshot.
      if (frame.type === 'snapshot') {
        for (const { key, layout } of frame.workspaces) {
          if (layout.closedTerminalTabs) {
            pending.add(key)
          }
        }
      }
      for (const [key, prior] of previous) {
        if (prior?.closedTerminalTabs !== after[key]?.closedTerminalTabs) {
          pending.add(key)
        }
      }
    },
    /** The frame's close patch, once; empty when no frame changed a close record. `after` is the store with the flush's patch. */
    take(before: AppState, after: AppState, cache: WorkspaceLayoutCache): Partial<AppState> {
      if (pending.size === 0) {
        return {}
      }
      const patch = {
        ...frameClosedTerminalTabsPatch(before, cache, pending),
        ...closedTabRecordsPatch(after, cache, pending)
      }
      pending.clear()
      return patch
    }
  }
}
