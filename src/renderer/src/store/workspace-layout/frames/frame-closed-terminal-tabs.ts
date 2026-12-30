import { retireClaimedSleepRecord } from '@/lib/agent-session/resume/sleep-record-retirement'
import { recordTabWasClosed } from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
// upward-import-ok: the window's one PTY exit fan-out lives with the terminal panes.
import { subscribeToPtyExit } from '@/components/terminal-pane/pty-transport/delivery/pty-dispatcher'
// upward-import-ok: an exit heard before the close's frame is kept only there.
import { hasPreHandlerPtyExit } from '@/components/terminal-pane/pty-transport/delivery/pty-pre-handler-buffer'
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

type TabOwners = Pick<
  AppState,
  'tabsByWorktree' | 'unifiedTabsByWorktree' | 'terminalLayoutsByTabId'
>

type RetirementStore = {
  getState: () => AppState
  setState: (patch: Partial<AppState>) => void
  subscribe: (listener: (state: AppState) => void) => () => void
}

/** A working agent of the tab: main clears it when its terminal exits, a refused stop keeps it. */
function tabHasWorkingAgent(state: AppState, tabId: string): boolean {
  for (const paneKey of state.agentStatusByPaneKey.keysForTab(tabId)) {
    const entry = state.agentStatusByPaneKey.get(paneKey)
    if (entry && entry.state !== 'done' && !entry.paneSleep) {
      return true
    }
  }
  return false
}

/** Drops a closed tab's agent rows and unread markers, as in this window's own close. */
function retireClosedTab(store: RetirementStore, tabId: string, owners: TabOwners): void {
  const set: AppStoreSet = (partial) =>
    store.setState(typeof partial === 'function' ? partial(store.getState()) : partial)
  const { unreadTerminalTabs, unreadAgentCompletionPanes } = store.getState()
  settleAttentionRemovedBy(
    set,
    store.getState,
    () => set((state) => removeTabsAttention(state, [tabId])),
    { before: { ...owners, unreadTerminalTabs, unreadAgentCompletionPanes } }
  )
  // No workspace named: this window may not hold all its tabs, so their Done rows would read as orphans.
  sweepRetiredTerminalTabState(store.getState(), tabId)
}

export function createFrameClosedTerminalTabs(awaitTerminalExit = true) {
  const pending = new Set<string>()
  const newlyClosed = new Set<string>()
  /** The terminals each closed tab still ran in the frame before its close. */
  const runningPtyIds = new Map<string, string[]>()
  /** Without `pty:exit`, closed tabs whose agent still works, retired once main clears its status. */
  const awaitingStatusClear = new Map<string, TabOwners>()
  let stopAwaitingStatusClear: (() => void) | null = null
  const awaitStatusClear = (store: RetirementStore, tabId: string, owners: TabOwners): void => {
    awaitingStatusClear.set(tabId, owners)
    if (stopAwaitingStatusClear) {
      return
    }
    let statuses = store.getState().agentStatusByPaneKey
    stopAwaitingStatusClear = store.subscribe((state) => {
      if (state.agentStatusByPaneKey === statuses) {
        return
      }
      statuses = state.agentStatusByPaneKey
      const cleared = [...awaitingStatusClear].filter(([id]) => !tabHasWorkingAgent(state, id))
      for (const [id] of cleared) {
        awaitingStatusClear.delete(id)
      }
      if (awaitingStatusClear.size === 0) {
        stopAwaitingStatusClear?.()
        stopAwaitingStatusClear = null
      }
      for (const [id, tabOwners] of cleared) {
        retireClosedTab(store, id, tabOwners)
      }
    })
  }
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
        const closes = after[key]?.closedTerminalTabs
        if (prior?.closedTerminalTabs === closes) {
          continue
        }
        pending.add(key)
        for (const { entityId, terminal } of prior?.tabs ?? []) {
          if (terminal && closes && Object.hasOwn(closes, entityId)) {
            runningPtyIds.set(
              entityId,
              terminal.panes.flatMap(({ ptyId, status }) => (ptyId && !status ? [ptyId] : []))
            )
          }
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
    /** Once the frame is shown. Main records a close before it stops the terminal, and a refused stop
     *  leaves the agent running: its row goes only when the terminal has exited. */
    retire(store: RetirementStore, before: AppState): void {
      if (newlyClosed.size === 0) {
        runningPtyIds.clear()
        return
      }
      const { tabsByWorktree, unifiedTabsByWorktree, terminalLayoutsByTabId } = before
      const owners = { tabsByWorktree, unifiedTabsByWorktree, terminalLayoutsByTabId }
      for (const tabId of newlyClosed) {
        const running = new Set(
          runningPtyIds.get(tabId)?.filter((ptyId) => !hasPreHandlerPtyExit(ptyId))
        )
        if (!awaitTerminalExit) {
          if (running.size > 0 && tabHasWorkingAgent(store.getState(), tabId)) {
            awaitStatusClear(store, tabId, owners)
          } else {
            retireClosedTab(store, tabId, owners)
          }
          continue
        }
        if (running.size === 0) {
          retireClosedTab(store, tabId, owners)
        }
        for (const ptyId of running) {
          subscribeToPtyExit(ptyId, () => {
            running.delete(ptyId)
            if (running.size === 0) {
              retireClosedTab(store, tabId, owners)
            }
          })
        }
      }
      newlyClosed.clear()
      runningPtyIds.clear()
    },
    dispose(): void {
      stopAwaitingStatusClear?.()
      stopAwaitingStatusClear = null
      awaitingStatusClear.clear()
    }
  }
}
