import { hostSnapshotAffirmsWorktreeContents } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'

export const CHAT_RETURN_VERIFY_MS = 5_000
// The deadline starts when the file returns. Retrying the same chat must not renew it.
export type LateChatConfirmation = 'pending' | number

// Later picks replace the previous tab, handle, launch or tentative return.
export type PendingSessionSelection =
  | {
      kind: 'tab'
      tabId: string
      fallbackTabId?: string
      retryUntil?: number
      lateConfirmation?: LateChatConfirmation
      verifiedStreamEpoch?: string | null
      confirmingReturn?: true
      unlisted?: UnlistedCreatedTab
    }
  | { kind: 'terminal'; handle: string; tabId: string | null; unlisted?: UnlistedCreatedTab }
  | { kind: 'returned-file'; chatId: string; fileId: string; until: number }
  | LaunchedSessionSelection

export type CreatedTerminalTab = Extract<MobileSessionTab, { type: 'terminal' }>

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
  markdownPath?: string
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
  reply: { handle: string } | { sessionId: string } | { markdownPath: string }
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

/** A newer pick or open wins over a tab still being made. */
export function dropLaunchedSelection(pending: { current: PendingSessionSelection | null }): void {
  if (pending.current?.kind === 'launched') {
    pending.current = null
  }
}

export function isRecoveringChatReturn(
  selection: PendingSessionSelection | null,
  snapshot: SessionTabsResult
): boolean {
  if (selection?.kind === 'returned-file') {
    return selection.until > Date.now()
  }
  if (selection?.kind !== 'tab' || !selection.fallbackTabId) {
    return false
  }
  // Older hosts may only send placeholders. Local tab updates still cannot settle Back.
  return (
    selection.retryUntil === undefined ||
    Date.now() < selection.retryUntil ||
    hostSnapshotAffirmsWorktreeContents(snapshot)
  )
}

// A deliberate file pick or edit cancels a late Back confirmation.
export function keepReturnedFile(
  pending: { current: PendingSessionSelection | null },
  fileId: string
): void {
  if (pending.current?.kind === 'returned-file' && pending.current.fileId === fileId) {
    pending.current = null
  }
}

export function pendingSelectionTabId(selection: PendingSessionSelection | null): string | null {
  return selection?.kind === 'tab' || selection?.kind === 'terminal' ? selection.tabId : null
}

export function pendingSelectionHandle(selection: PendingSessionSelection | null): string | null {
  return selection?.kind === 'terminal' ? selection.handle : null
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

export function resolvePendingSelection(
  selection: PendingSessionSelection | null,
  tabs: readonly MobileSessionTab[],
  fromHost: boolean,
  snapshot: SessionTabsResult,
  source?: 'stream' | 'list'
): {
  selection: PendingSessionSelection | null
  landed: MobileSessionTab | null
  restoredTabId?: string
} {
  // A timeout can precede the actual activation. Only its chat can take over the untouched file.
  if (selection?.kind === 'returned-file' && fromHost) {
    const chat = tabs.find((tab) => tab.id === selection.chatId)
    if (
      !chat ||
      Date.now() >= selection.until ||
      !tabs.some((tab) => tab.id === selection.fileId)
    ) {
      return { selection: null, landed: null }
    }
    return chat.isActive
      ? { selection: null, landed: null, restoredTabId: chat.id }
      : { selection, landed: null }
  }
  // A dropped reply can hide a successful return. A cached row cannot confirm or refuse it.
  if (selection?.kind === 'tab' && selection.fallbackTabId && fromHost) {
    const chat = tabs.find((tab) => tab.id === selection.tabId)
    // A stream can still describe the pre-activation selection while supplying newer tab inventory.
    if (
      source === 'stream' &&
      chat &&
      !chat.isActive &&
      (selection.retryUntil === undefined || Date.now() < selection.retryUntil) &&
      selection.verifiedStreamEpoch !== (snapshot.publicationEpoch ?? null)
    ) {
      return { selection, landed: null }
    }
    if (
      chat?.type === 'agent-session' &&
      snapshot.agentSessionsUnverifiable &&
      !snapshot.tabs.some((tab) => tab.id === chat.id)
    ) {
      return { selection, landed: null }
    }
    return {
      selection:
        selection.lateConfirmation !== undefined &&
        chat &&
        !chat.isActive &&
        tabs.some((t) => t.id === selection.fallbackTabId)
          ? {
              kind: 'returned-file',
              chatId: chat.id,
              fileId: selection.fallbackTabId,
              until:
                selection.lateConfirmation === 'pending'
                  ? Date.now() + CHAT_RETURN_VERIFY_MS
                  : selection.lateConfirmation
            }
          : null,
      landed: null,
      restoredTabId: chat?.isActive ? selection.tabId : selection.fallbackTabId
    }
  }
  if (selection?.kind !== 'launched') {
    return { selection, landed: null }
  }
  // A phone-only draft of a removed note can have the new note's path.
  const landed = tabs.find(
    (tab) =>
      isLaunchedTab(tab, selection.surface) &&
      (tab.type !== 'markdown' || snapshot.tabs.some((listed) => listed.id === tab.id))
  )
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
  if (tab.type === 'markdown') {
    return tab.relativePath === surface.markdownPath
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
