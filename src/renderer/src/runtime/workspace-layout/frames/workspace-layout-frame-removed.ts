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
  markerTabAddressId,
  paneKeyTabId,
  workspaceMarkerTabs,
  type MarkerTab
} from '@/store/slices/workspace-attention/workspace-live-markers'
import type { WorkspaceAttentionSet } from '@/store/slices/workspace-attention/workspace-attention-contract'
import { botGroupRoomSessions } from '@/lib/bot-group-room-sessions'
import { ownWorkspaceKeys } from '@/lib/workspace/ownership/own-workspace-entries'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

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
          // A first snapshot lists closes long settled beside one made after the session was read;
          // a tab it lays out again under its closed id is no close, and its later exit no news.
          if (!prev) {
            if (closes && !laysOutAgain(closes, key, tabId)) {
              unseenClosedTabs.set(tabId, key)
            }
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
      // A tab main lays out again (moved or reopened, maybe in a group this window does not draw)
      // keeps what it has.
      const closed = [...closedTabs].filter(
        ([tabId, key]) => closes !== null && !laysOutAgain(closes, key, tabId)
      )
      closedTabs.clear()
      if (closes && closed.length > 0) {
        retireTabs(store, before, closed, closes)
      }
    },
    // Recorded closes outlive a redraw reset: a close during startup restore still retires.
    clear: (): void => removed.clear()
  }
}

/** Whether main lays a closed tab out again: in a layout this window has, or a group it does not draw. */
function laysOutAgain(closes: MutableWorkspaceLayoutCache, key: string, tabId: string): boolean {
  return (
    closes.workspacesWithTabEntity(tabId).length > 0 ||
    closes.get(key)?.closedTerminalTabs?.[tabId]?.liveInLayout === true
  )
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

/** The tabs a layout tab owns markers as: the ones workspaceLiveMarkerTabIds reads from the store's tabs. */
function markerTabsOf(tab: PublishedTab): MarkerTab[] {
  return tab.kind === 'terminal'
    ? [{ id: tab.entityId, sessionId: null }]
    : tab.kind === 'agent-session'
      ? [{ id: tab.id, sessionId: tab.entityId }]
      : tab.kind === 'room'
        ? botGroupRoomSessions(tab.entityId)
        : []
}

/** Whether a tab main still lays out holds a marker, drawn by this window or not. */
function layoutHoldsMarker(
  state: AppState,
  layout: PublishedWorkspaceLayout | undefined,
  cache: WorkspaceLayoutCache
): boolean {
  const completions = completionPaneKeysByTabId(state.unreadAgentCompletionPanes)
  const holds = (tab: MarkerTab): boolean =>
    Boolean(state.unreadTerminalTabs[tab.id]) ||
    (tab.sessionId === null
      ? completions.has(tab.id)
      : Boolean(state.unreadAgentCompletionPanes[chatPaneKey(tab.sessionId)]))
  if ((layout?.tabs ?? []).some((tab) => markerTabsOf(tab).some(holds))) {
    return true
  }
  // Groups another window draws are unseen here: a marker on a tab this window cannot place may be
  // theirs, so it holds the flag until it goes.
  return layout?.hasHiddenGroups === true && holdsUnplacedMarker(state, cache)
}

/** Whether the store holds a marker on a tab no layout this window has lays out, nor the store draws. */
function holdsUnplacedMarker(state: AppState, cache: WorkspaceLayoutCache): boolean {
  const tabs = Object.values(cache).flatMap((layout) => layout.tabs.flatMap(markerTabsOf))
  // What the store draws of this window's own workspaces from any source, a paired server's too,
  // sits in its own workspace.
  for (const workspaceId of new Set([
    ...ownWorkspaceKeys(state.tabsByWorktree),
    ...ownWorkspaceKeys(state.unifiedTabsByWorktree)
  ])) {
    tabs.push(...workspaceMarkerTabs(state, workspaceId))
  }
  const placed = new Set<string>()
  for (const tab of tabs) {
    // A chat's bell and completion keys name its conversation address.
    placed.add(tab.id).add(markerTabAddressId(tab))
  }
  const unplaced = (tabId: string | null): boolean => tabId !== null && !placed.has(tabId)
  return (
    Object.keys(state.unreadTerminalTabs).some(
      (tabId) => Boolean(state.unreadTerminalTabs[tabId]) && unplaced(tabId)
    ) || Object.keys(state.unreadAgentCompletionPanes).some((key) => unplaced(paneKeyTabId(key)))
  )
}

function retireTabs(
  store: RetirementStore,
  before: AppState,
  closed: readonly (readonly [tabId: string, worktreeId: string])[],
  closes: MutableWorkspaceLayoutCache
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
    { tabsBefore: before, settleFlags: false }
  )
  // The frame's workspace settles here, drawn or not, but not while a tab main lays out holds a
  // marker: the store lists only the tabs this window draws, maybe none of the workspace.
  if (!sameMarkers(markers, store.getState())) {
    for (const worktreeId of new Set(closed.map(([, key]) => key))) {
      if (!layoutHoldsMarker(store.getState(), closes.get(worktreeId), closes.current)) {
        settleWorkspaceUnreadFlag(set, store.getState, worktreeId, 'markers')
      }
    }
  }
  for (const tabId of tabIds) {
    store.getState().dropAgentStatusByTabPrefix(tabId)
  }
}
