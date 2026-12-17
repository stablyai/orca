// Shown workspaces main removed: they build from no layout, so what the store shows of them goes.
// A tab main recorded as closed takes its agent rows and markers along, as a window close does.

import type {
  MutableWorkspaceLayoutCache,
  WorkspaceLayoutCache
} from '@/store/workspace-layout/workspace-layout-cache'
import type { AppState } from '@/store/types'
import { removeSleepingAgentSessionsForTab } from '@/store/terminals/retirement/terminal-tab-retirement'
import { removeTabsAttention } from '@/store/slices/workspace-attention/subject-attention-transitions'
import {
  sameMarkers,
  settleAttentionRemovedBy
} from '@/store/slices/workspace-attention/attention-removal-follow-up'
import { settleWorkspaceUnreadFlag } from '@/store/slices/workspace-attention/workspace-unread-flag'
import {
  completionPaneKeysByTabId,
  paneKeyTabId,
  type MarkerTab
} from '@/store/slices/workspace-attention/workspace-live-markers'
import type { WorkspaceAttentionSet } from '@/store/slices/workspace-attention/workspace-attention-contract'
import { botGroupRoomSessions } from '@/lib/bot-group-room-sessions'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

type RetirementStore = {
  getState: () => AppState
  setState: (patch: Partial<AppState>) => void
}

/** `closes`: the cache of main's own frames; a paired server's tab ids are its own to retire. */
export function createRemovedWorkspaces(closes: MutableWorkspaceLayoutCache | null) {
  const removed = new Set<string>()
  /** Tab id → workspace key of each close main recorded since the last flush. */
  const closedTabs = new Map<string, string>()
  /** The same for closes in a layout this window had not seen: a tab still holding state is news. */
  const unseenClosedTabs = new Map<string, string>()
  return {
    /** Before the frame is noted: `shown` still names what the store draws. */
    noteFrame(
      previous: ReadonlyMap<string, PublishedWorkspaceLayout | undefined>,
      after: WorkspaceLayoutCache,
      shown: ReadonlySet<string>
    ): void {
      for (const [key, prev] of previous) {
        if (prev !== undefined && !Object.hasOwn(after, key) && shown.has(key)) {
          removed.add(key)
        }
        const recorded = closes ? after[key]?.closedTerminalTabs : undefined
        if (!recorded || recorded === prev?.closedTerminalTabs) {
          continue
        }
        for (const [tabId, close] of Object.entries(recorded)) {
          if ((close.reason ?? 'user') !== 'user') {
            continue
          }
          // A first snapshot lists closes long settled beside one made after the session was read.
          if (!prev) {
            unseenClosedTabs.set(tabId, key)
          } else if (prev.closedTerminalTabs?.[tabId]?.closedAt !== close.closedAt) {
            closedTabs.set(tabId, key)
          }
        }
      }
    },
    /** The removed ones still absent that the source owns, as builds of this flush. */
    takeInto(
      cache: WorkspaceLayoutCache,
      owns: (key: string) => boolean,
      workspaceBuilt: string[]
    ): void {
      if (removed.size === 0) {
        return
      }
      for (const key of removed) {
        if (!cache[key] && owns(key)) {
          workspaceBuilt.push(key)
        }
      }
      removed.clear()
    },
    /** After the flush: `before` is the store as it was, still showing the closed tabs it drew. */
    retireClosedTabs(store: RetirementStore, before: AppState): void {
      if (unseenClosedTabs.size > 0) {
        const holdsState = holdsAgentState(store.getState())
        for (const [tabId, key] of unseenClosedTabs) {
          if (!closedTabs.has(tabId) && holdsState(tabId)) {
            closedTabs.set(tabId, key)
          }
        }
        unseenClosedTabs.clear()
      }
      // A tab main lays out again (moved or reopened) keeps what it has.
      const closed = [...closedTabs].filter(
        ([tabId]) => closes?.workspacesWithTabEntity(tabId).length === 0
      )
      closedTabs.clear()
      if (closed.length > 0) {
        retireTabs(store, before, closed, (key) => closes?.get(key))
      }
    },
    // Recorded closes outlive a redraw reset: a close during startup restore still retires.
    clear: (): void => removed.clear()
  }
}

/** Whether the store still holds agent rows, markers or sleeping sessions of a tab. */
function holdsAgentState(state: AppState): (tabId: string) => boolean {
  const completions = completionPaneKeysByTabId(state.unreadAgentCompletionPanes)
  const sleeping = new Set<string | null | undefined>()
  for (const [paneKey, record] of Object.entries(state.sleepingAgentSessionsByPaneKey)) {
    sleeping.add(paneKeyTabId(paneKey)).add(record.tabId)
  }
  return (tabId) =>
    Boolean(state.unreadTerminalTabs[tabId]) ||
    completions.has(tabId) ||
    sleeping.has(tabId) ||
    !state.agentStatusByPaneKey.keysForTab(tabId).next().done
}

/** Whether a tab main still lays out holds a marker, drawn by this window or not. */
function layoutHoldsMarker(state: AppState, layout: PublishedWorkspaceLayout | undefined): boolean {
  const completions = completionPaneKeysByTabId(state.unreadAgentCompletionPanes)
  // The marker tabs and keys workspaceLiveMarkerTabIds reads from the store's tabs.
  const holds = (tab: MarkerTab): boolean =>
    Boolean(state.unreadTerminalTabs[tab.id]) ||
    (tab.sessionId === null
      ? completions.has(tab.id)
      : Boolean(state.unreadAgentCompletionPanes[chatPaneKey(tab.sessionId)]))
  return (layout?.tabs ?? []).some((tab) =>
    tab.kind === 'terminal'
      ? holds({ id: tab.entityId, sessionId: null })
      : tab.kind === 'agent-session'
        ? holds({ id: tab.id, sessionId: tab.entityId })
        : tab.kind === 'room' && botGroupRoomSessions(tab.entityId).some(holds)
  )
}

function retireTabs(
  store: RetirementStore,
  before: AppState,
  closed: readonly (readonly [tabId: string, worktreeId: string])[],
  layoutOf: (key: string) => PublishedWorkspaceLayout | undefined
): void {
  const tabIds = closed.map(([tabId]) => tabId)
  const set: WorkspaceAttentionSet = (partial) =>
    store.setState(typeof partial === 'function' ? partial(store.getState()) : partial)
  const markers = store.getState()
  settleAttentionRemovedBy(
    set,
    store.getState,
    () =>
      set((s) => ({
        ...removeTabsAttention(s, tabIds),
        sleepingAgentSessionsByPaneKey: tabIds.reduce(
          (sleeping, tabId) => removeSleepingAgentSessionsForTab(sleeping, tabId),
          s.sleepingAgentSessionsByPaneKey
        )
      })),
    { tabsBefore: before }
  )
  // Unattributed markers (the window never drew the tab) settle on the frame's workspace, but not
  // while a sibling in main's layout holds one: an undrawn workspace's store does not list it.
  if (!sameMarkers(markers, store.getState())) {
    for (const worktreeId of new Set(closed.map(([, key]) => key))) {
      if (!layoutHoldsMarker(store.getState(), layoutOf(worktreeId))) {
        settleWorkspaceUnreadFlag(set, store.getState, worktreeId, 'markers')
      }
    }
  }
  for (const tabId of tabIds) {
    store.getState().dropAgentStatusByTabPrefix(tabId)
  }
}
