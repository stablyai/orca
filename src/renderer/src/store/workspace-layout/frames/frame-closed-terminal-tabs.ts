import { retireClaimedSleepRecord } from '@/lib/agent-session/resume/sleep-record-retirement'
import { recordTabWasClosed } from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import { recordDraft } from '../../record-transitions/keyed-record-transitions'
import { removeTabsAttention } from '../../slices/workspace-attention/subject-attention-transitions'
import { settleAttentionRemovedBy } from '../../slices/workspace-attention/attention-removal-follow-up'
import { sweepRetiredTerminalTabState } from '../../terminals/retirement/retired-terminal-tab-state-sweep'
import { sleepingAgentRecordIndex } from '../../terminals/sleep/sleeping-agent-record-index'
import type { AppState, AppStoreSet } from '../../types'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceLayoutCache, WorkspaceLayoutCachePrevious } from '../workspace-layout-cache'

/** Main's close records are authoritative and retire the closed tabs' sleeping records; pty-exit ones are skipped, as a window never records them. */
function frameClosedTerminalTabsPatch(
  state: AppState,
  cache: WorkspaceLayoutCache,
  keys: Iterable<string>,
  /** Takes each tab whose close is news to the store. */
  newlyClosed: Set<string>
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
      // A phone, the CLI or another window closed it, so this window's closeTab never ran.
      retireClaimedSleepRecord(close.reason, state.automaticAgentResumeClaimsByTabId?.[tabId])
      const next = { ...close, worktreeId: layout.worktreeId }
      if (!sameJson(closed.get(tabId), next)) {
        closed.set(tabId, next)
        newlyClosed.add(tabId)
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

type RetirementStore = {
  getState: () => AppState
  setState: (patch: Partial<AppState>) => void
}

export function createFrameClosedTerminalTabs() {
  const pending = new Set<string>()
  const newlyClosed = new Set<string>()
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
    /** The frame's close patch, once; empty when no frame changed a close record. */
    take(before: AppState, cache: WorkspaceLayoutCache): Partial<AppState> {
      if (pending.size === 0) {
        return {}
      }
      const patch = frameClosedTerminalTabsPatch(before, cache, pending, newlyClosed)
      pending.clear()
      return patch
    },
    /** Once the frame is shown: the closed tabs' agent rows and unread markers go, as in this window's own close. */
    retire(store: RetirementStore, before: AppState): void {
      if (newlyClosed.size === 0) {
        return
      }
      const closed = [...newlyClosed]
      newlyClosed.clear()
      const set: AppStoreSet = (partial) =>
        store.setState(typeof partial === 'function' ? partial(store.getState()) : partial)
      settleAttentionRemovedBy(
        set,
        store.getState,
        () => set((state) => removeTabsAttention(state, closed)),
        { before }
      )
      // No workspace named: this window may not hold all its tabs, so their Done rows would read as orphans.
      for (const tabId of closed) {
        sweepRetiredTerminalTabState(store.getState(), tabId)
      }
    }
  }
}
