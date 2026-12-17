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
import type { WorkspaceAttentionSet } from '@/store/slices/workspace-attention/workspace-attention-contract'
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
        // Against the layout before: a stream's first snapshot lists closes long settled.
        const recorded = closes ? after[key]?.closedTerminalTabs : undefined
        if (!prev || !recorded || recorded === prev.closedTerminalTabs) {
          continue
        }
        for (const [tabId, close] of Object.entries(recorded)) {
          if (
            (close.reason ?? 'user') === 'user' &&
            prev.closedTerminalTabs?.[tabId]?.closedAt !== close.closedAt
          ) {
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
      // A tab main lays out again (moved or reopened) keeps what it has.
      const closed = [...closedTabs].filter(
        ([tabId]) => closes?.workspacesWithTabEntity(tabId).length === 0
      )
      closedTabs.clear()
      if (closed.length > 0) {
        retireTabs(store, before, closed)
      }
    },
    // Recorded closes outlive a redraw reset: a close during startup restore still retires.
    clear: (): void => removed.clear()
  }
}

function retireTabs(
  store: RetirementStore,
  before: AppState,
  closed: readonly (readonly [tabId: string, worktreeId: string])[]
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
  // Unattributed markers (the window never drew the tab) settle on the frame's workspace.
  if (!sameMarkers(markers, store.getState())) {
    for (const worktreeId of new Set(closed.map(([, key]) => key))) {
      settleWorkspaceUnreadFlag(set, store.getState, worktreeId, 'markers')
    }
  }
  for (const tabId of tabIds) {
    store.getState().dropAgentStatusByTabPrefix(tabId)
  }
}
