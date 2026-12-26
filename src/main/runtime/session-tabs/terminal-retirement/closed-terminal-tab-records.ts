import type {
  RuntimeMobileSessionClosedTerminalSurface,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { hasClosedTerminalTabRecord } from '../../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import {
  appendClosedTerminalSurfaces,
  dropClosedSurfacesOfListedTabs
} from '../../../../shared/workspace-layout/terminal-surfaces/terminal-retirement-proof-ledger'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { workspaceSessionListsTerminalTab } from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'

export type TerminalTabCloseEvidence = {
  session: () => WorkspaceSessionState | null
  /** Whether the host certified the process exited, not merely disconnected. */
  ptyExited: (ptyId: string) => boolean
}

/** Rows of terminal tabs `existing` listed and `next` does not list at all, by tab. */
function droppedTerminalTabs(
  existing: RuntimeMobileSessionTabsSnapshot,
  next: RuntimeMobileSessionTabsSnapshot
): Map<string, RuntimeMobileSessionTerminalTab[]> {
  const listed = new Set(
    next.tabs.flatMap((tab) => (tab.type === 'terminal' ? [tab.parentTabId] : []))
  )
  const dropped = new Map<string, RuntimeMobileSessionTerminalTab[]>()
  for (const tab of existing.tabs) {
    if (tab.type === 'terminal' && !listed.has(tab.parentTabId)) {
      dropped.set(tab.parentTabId, [...(dropped.get(tab.parentTabId) ?? []), tab])
    }
  }
  return dropped
}

/** A recreated worktree's rows say nothing about its predecessor's tabs. */
function isRecreated(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  existing: RuntimeMobileSessionTabsSnapshot | undefined
): boolean {
  return (
    existing?.worktreeInstanceId !== undefined &&
    existing.worktreeInstanceId !== snapshot.worktreeInstanceId
  )
}

/** Names the tabs whose removal left the list with no terminal, for as long as it has none.
 *  Close records cannot tell this alone: replayed ones miss the exits a restarted host forgot. */
export function recordLastTerminalTabs(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  existing: RuntimeMobileSessionTabsSnapshot | undefined
): RuntimeMobileSessionTabsSnapshot {
  let lastTerminalTabIds: string[] | undefined
  if (
    existing &&
    !isRecreated(snapshot, existing) &&
    !snapshot.tabs.some((tab) => tab.type === 'terminal')
  ) {
    const dropped = [...droppedTerminalTabs(existing, snapshot).keys()]
    lastTerminalTabIds = dropped.length > 0 ? dropped : existing.lastTerminalTabIds
  }
  return lastTerminalTabIds === snapshot.lastTerminalTabIds
    ? snapshot
    : { ...snapshot, lastTerminalTabIds }
}

/** Whether the list is empty because the user closed its last terminals; false when the host cannot tell. */
export function userEmptiedTabList(snapshot: RuntimeMobileSessionTabsSnapshot): boolean {
  const { tabs, lastTerminalTabIds, closedTerminalSurfaces } = snapshot
  return (
    tabs.length === 0 &&
    lastTerminalTabIds !== undefined &&
    lastTerminalTabIds.every((tabId) =>
      closedTerminalSurfaces?.some(
        (closed) => closed.parentTabId === tabId && closed.reason === 'user'
      )
    )
  )
}

function everyPaneExited(
  panes: readonly RuntimeMobileSessionTerminalTab[],
  ptyExited: TerminalTabCloseEvidence['ptyExited']
): boolean {
  return panes.every((pane) => {
    const ptyId = pane.parentLayout?.ptyIdsByLeafId?.[pane.leafId] ?? pane.ptyId
    return ptyId ? ptyExited(ptyId) : false
  })
}

function isListedAnywhere(session: WorkspaceSessionState, tabId: string): boolean {
  return Object.keys(session.tabsByWorktree).some((worktreeId) =>
    workspaceSessionListsTerminalTab(session, worktreeId, tabId)
  )
}

/** This worktree's close tombstones, oldest first so the newest survive the cap. */
function tombstonedTabs(
  session: WorkspaceSessionState,
  worktreeId: string
): RuntimeMobileSessionClosedTerminalSurface[] {
  const tombstones = session.closedTerminalTabTombstonesByTabId ?? {}
  return (
    Object.keys(tombstones)
      .filter((tabId) => hasClosedTerminalTabRecord(tombstones, tabId, worktreeId))
      .sort((a, b) => tombstones[a]!.closedAt - tombstones[b]!.closedAt)
      // An older build's tombstone names no reason: it recorded only user closes.
      .map((parentTabId) => ({ parentTabId, reason: tombstones[parentTabId]!.reason ?? 'user' }))
  )
}

/** The snapshot once a tab it records as exited was also closed on purpose; null when none was. */
export function withLaterCloseReasons(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  getSession: () => WorkspaceSessionState | null
): RuntimeMobileSessionTabsSnapshot | null {
  const exited = snapshot.closedTerminalSurfaces?.filter(({ reason }) => reason === 'pty-exit')
  const session = exited?.length ? getSession() : null
  if (!exited || !session) {
    return null
  }
  const tombstones = session.closedTerminalTabTombstonesByTabId
  const closed = exited.flatMap(({ parentTabId }): RuntimeMobileSessionClosedTerminalSurface[] => {
    if (!hasClosedTerminalTabRecord(tombstones, parentTabId, snapshot.worktree)) {
      return []
    }
    const reason = tombstones?.[parentTabId]?.reason ?? 'user'
    return reason === 'pty-exit' || isListedAnywhere(session, parentTabId)
      ? []
      : [{ parentTabId, reason }]
  })
  return closed.length > 0
    ? {
        ...snapshot,
        closedTerminalSurfaces: appendClosedTerminalSurfaces(
          snapshot.closedTerminalSurfaces,
          closed
        )
      }
    : null
}

/** Records the tabs the host closed, so clients need not infer a close from absence.
 *  Absence alone records nothing: an unsaved or moved tab is just as absent. */
export function recordClosedTerminalTabs(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  existing: RuntimeMobileSessionTabsSnapshot | undefined,
  evidence: TerminalTabCloseEvidence
): RuntimeMobileSessionTabsSnapshot {
  if (existing?.tabs === snapshot.tabs) {
    return snapshot
  }
  if (isRecreated(snapshot, existing)) {
    return snapshot
  }
  const dropped = existing ? droppedTerminalTabs(existing, snapshot) : null
  const session = dropped?.size === 0 ? null : evidence.session()
  if (!session) {
    return snapshot
  }
  const tombstoned = tombstonedTabs(session, snapshot.worktree)
  // A first publication has no predecessor to drop tabs from, so a restarted host replays its saved closes.
  const candidates = dropped
    ? [...dropped].flatMap(([parentTabId, panes]): RuntimeMobileSessionClosedTerminalSurface[] => {
        const tombstone = tombstoned.find((closed) => closed.parentTabId === parentTabId)
        if (tombstone) {
          return [tombstone]
        }
        return everyPaneExited(panes, evidence.ptyExited)
          ? [{ parentTabId, reason: 'pty-exit' }]
          : []
      })
    : tombstoned
  const closed = dropClosedSurfacesOfListedTabs(
    candidates.filter((closed) => !isListedAnywhere(session, closed.parentTabId)),
    snapshot.tabs
  )
  return closed.length > 0
    ? {
        ...snapshot,
        closedTerminalSurfaces: appendClosedTerminalSurfaces(
          snapshot.closedTerminalSurfaces,
          closed
        )
      }
    : snapshot
}
