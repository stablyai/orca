import { placeCreatedSessionTab } from '../../../../src/shared/workspace-layout/tab-groups/session-tab-placement'
import type { MobileSessionTab } from './mobile-session-tabs'

// Use one pending choice so tab, handle and launch selections cannot each leave stale state; later picks replace launch-owned locks.
export type PendingSessionSelection =
  | { kind: 'tab'; tabId: string; unlisted?: UnlistedCreatedTab }
  | { kind: 'terminal'; handle: string; tabId: string | null; unlisted?: UnlistedCreatedTab }
  | LaunchedSessionSelection

type CreatedTerminalTab = Extract<MobileSessionTab, { type: 'terminal' }>

/** A terminal the host created but has not listed yet. */
type UnlistedCreatedTab = {
  tab: CreatedTerminalTab
  afterTabId: string | undefined
  snapshotsLeft: number
}

type LaunchedSessionSelection = {
  kind: 'launched'
  lock: string
  surface: LaunchedSurface
  snapshotsLeft: number | null
  /** A CLI pick opens as a terminal even where this device shows agent terminals as chats. */
  terminalView?: boolean
}

// Match launches by reserved pane, returned handle or session id; structured chats are not listed under the reserved tab id.
export type LaunchedSurface = {
  pane: { tabId: string; leafId: string } | null
  sessionId: string | null
  handle: string | null
}

// Why: a launch or create reply can beat its tab's publication; a few snapshots cover that without a timer.
export const LAUNCHED_SELECTION_SNAPSHOT_BUDGET = 5

export function launchedSelection(
  lock: string,
  surface: Partial<LaunchedSurface>,
  snapshotsLeft: number | null = LAUNCHED_SELECTION_SNAPSHOT_BUDGET
): LaunchedSessionSelection {
  return {
    kind: 'launched',
    lock,
    surface: { pane: null, sessionId: null, handle: null, ...surface },
    snapshotsLeft
  }
}

// Apply only the matching launch’s reply so later user picks survive.
export function withLaunchReply(
  selection: PendingSessionSelection | null,
  lock: string,
  reply: { handle: string } | { sessionId: string }
): PendingSessionSelection | null {
  if (selection?.kind !== 'launched' || selection.lock !== lock) {
    return selection
  }
  return {
    ...selection,
    surface: { ...selection.surface, ...reply },
    snapshotsLeft: LAUNCHED_SELECTION_SNAPSHOT_BUDGET
  }
}

// Clear only the unanswered launch’s own wait, preserving newer picks.
export function withoutUnansweredLaunch(
  selection: PendingSessionSelection | null,
  lock: string
): PendingSessionSelection | null {
  return selection?.kind === 'launched' &&
    selection.lock === lock &&
    selection.snapshotsLeft === null
    ? null
    : selection
}

export function pendingSelectionTabId(selection: PendingSessionSelection | null): string | null {
  return selection?.kind === 'tab' || selection?.kind === 'terminal' ? selection.tabId : null
}

export function pendingSelectionHandle(selection: PendingSessionSelection | null): string | null {
  return selection?.kind === 'terminal' ? selection.handle : null
}

export function armCreatedSelection(
  scope: {
    pendingSelectionRef: { current: PendingSessionSelection | null }
    sessionTabsRef: { readonly current: readonly MobileSessionTab[] }
  },
  created: CreatedTerminalTab,
  afterTabId: string | undefined
): void {
  // Once the host has listed the tab, its absence means it closed.
  const unlisted = scope.sessionTabsRef.current.some((tab) => tab.id === created.id)
    ? {}
    : {
        unlisted: {
          tab: { ...created, isActive: false },
          afterTabId,
          snapshotsLeft: LAUNCHED_SELECTION_SNAPSHOT_BUDGET
        }
      }
  scope.pendingSelectionRef.current =
    typeof created.terminal === 'string'
      ? { kind: 'terminal', handle: created.terminal, tabId: created.id, ...unlisted }
      : { kind: 'tab', tabId: created.id, ...unlisted }
}

export function unlistedCreatedTab(
  selection: PendingSessionSelection | null
): CreatedTerminalTab | null {
  return selection && selection.kind !== 'launched' ? (selection.unlisted?.tab ?? null) : null
}

/** Keeps a created tab in the strip until the host lists it or the snapshot budget runs out. */
export function keepUnlistedCreatedTab(
  selection: PendingSessionSelection | null,
  tabs: MobileSessionTab[]
): { selection: PendingSessionSelection | null; tabs: MobileSessionTab[] } {
  if (!selection || selection.kind === 'launched' || !selection.unlisted) {
    return { selection, tabs }
  }
  const { unlisted, ...listed } = selection
  if (
    tabs.some(
      (tab) =>
        tab.id === unlisted.tab.id ||
        (selection.kind === 'terminal' &&
          tab.type === 'terminal' &&
          tab.terminal === selection.handle)
    )
  ) {
    return { selection: listed, tabs }
  }
  const snapshotsLeft = unlisted.snapshotsLeft - 1
  if (snapshotsLeft === 0) {
    return { selection: null, tabs }
  }
  return {
    selection: { ...selection, unlisted: { ...unlisted, snapshotsLeft } },
    tabs: placeCreatedSessionTab(tabs, unlisted.tab, unlisted.afterTabId, {
      afterParentGroup: true
    })
  }
}

export function withoutPendingTabId(
  selection: PendingSessionSelection | null
): PendingSessionSelection | null {
  if (selection?.kind === 'terminal') {
    return { ...selection, tabId: null }
  }
  return selection?.kind === 'tab' ? null : selection
}

export function withoutPendingHandle(
  selection: PendingSessionSelection | null
): PendingSessionSelection | null {
  if (selection?.kind !== 'terminal') {
    return selection
  }
  return selection.tabId ? { kind: 'tab', tabId: selection.tabId } : null
}

// An explicit CLI pick pins only a tab this device would otherwise open as a chat.
export function pinsLaunchedTerminal(
  selection: LaunchedSessionSelection,
  landed: MobileSessionTab,
  view: { isTabChatView: (tabId: string) => boolean }
): boolean {
  return (
    selection.terminalView === true && landed.type === 'terminal' && view.isTabChatView(landed.id)
  )
}

export function resolveLaunchedSelection(
  selection: PendingSessionSelection | null,
  tabs: readonly MobileSessionTab[]
): { selection: PendingSessionSelection | null; landed: MobileSessionTab | null } {
  if (selection?.kind !== 'launched') {
    return { selection, landed: null }
  }
  const landed = tabs.find((tab) => isLaunchedTab(tab, selection.surface))
  if (landed) {
    return {
      selection:
        landed.type === 'terminal' && landed.terminal
          ? { kind: 'terminal', handle: landed.terminal, tabId: landed.id }
          : { kind: 'tab', tabId: landed.id },
      landed
    }
  }
  if (selection.snapshotsLeft === null) {
    return { selection, landed: null }
  }
  const snapshotsLeft = selection.snapshotsLeft - 1
  return {
    selection: snapshotsLeft > 0 ? { ...selection, snapshotsLeft } : null,
    landed: null
  }
}

export function isLaunchedSurfaceListed(
  tabs: readonly MobileSessionTab[],
  surface: Partial<LaunchedSurface>
): boolean {
  const known: LaunchedSurface = { pane: null, sessionId: null, handle: null, ...surface }
  // A host may list a launch's terminal tab before its agent exists; only a terminal proves a start.
  return tabs.some(
    (tab) => isLaunchedTab(tab, known) && (tab.type !== 'terminal' || tab.terminal !== null)
  )
}

function isLaunchedTab(tab: MobileSessionTab, surface: LaunchedSurface): boolean {
  if (tab.type === 'agent-session') {
    return surface.sessionId !== null && tab.sessionId === surface.sessionId
  }
  if (tab.type !== 'terminal') {
    return false
  }
  return (
    (surface.pane !== null &&
      tab.parentTabId === surface.pane.tabId &&
      tab.leafId === surface.pane.leafId) ||
    (surface.handle !== null && tab.terminal === surface.handle)
  )
}

export function pendingSelectionWantsHandle(
  selection: PendingSessionSelection | null,
  handle: string
): boolean {
  if (selection?.kind === 'terminal') {
    return selection.handle === handle
  }
  return selection?.kind === 'launched' && selection.surface.handle === handle
}
