import type {
  RuntimeMobileSessionTerminalTab,
  RuntimeMobileTerminalTheme
} from '../../../../../src/shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { AgentStatusEntry } from '../../../../../src/shared/agent-status/contracts/agent-status-types'
import { browserLoadErrorsEqual } from '../../../../../src/shared/browser/navigation/browser-load-failure'
import { translate } from '../../../i18n/mobile-i18n'
import type { MobileBrowserTab } from '../../../session/tabs/mobile-session-tabs'

export type TerminalRecord = {
  handle: string
  title: string
  terminalTheme?: RuntimeMobileTerminalTheme
  isActive: boolean
  /** From `terminal.list`; parked and proven-absent leaves report false. */
  connected?: boolean
  /** From `terminal.list`; a live PTY with no leaf, so it never appears as a tab. */
  orphaned?: boolean
  /** From `terminal.list`; the host's own pane identity, which tab snapshots never carry. */
  agentIdentity?: string
}

export type MobileTerminalSessionTab = Partial<
  Pick<
    RuntimeMobileSessionTerminalTab,
    'customTitle' | 'quickCommandLabel' | 'aiVaultTitle' | 'generatedTitle'
  >
> & {
  type: 'terminal'
  id: string
  title: string
  parentTabId?: string
  leafId?: string
  parentLayout?: { activeLeafId: string | null }
  status?: 'pending-handle' | 'ready'
  terminal: string | null
  ptyId?: string | null
  incarnationId?: string | null
  agentStatus?: AgentStatusEntry | null
  nativeChatIdentity?: unknown
  /** Host-provided launch context still parked as an unsent TUI-input draft. */
  launchDraft?: string
  launchDraftCreatedAt?: number
  appliedSessionOptions?: RuntimeMobileSessionTerminalTab['appliedSessionOptions']
  terminalTheme?: RuntimeMobileTerminalTheme
  unread?: true
  isActive: boolean
}

type MobileSessionTabLike = MobileSessionTabFields & { isPinned?: boolean }
type MobileSessionTabFields =
  | MobileTerminalSessionTab
  | {
      type: 'markdown'
      id: string
      title?: string
      filePath?: string
      relativePath?: string
      isDirty?: boolean
      documentVersion?: string
      isActive?: boolean
    }
  | {
      type: 'file'
      id: string
      title?: string
      filePath?: string
      relativePath?: string
      language?: string
      diffSource?: 'staged' | 'unstaged' | 'branch' | 'commit'
      oldPath?: string
      stagedInSubmodule?: boolean
      isDirty?: boolean
      isActive?: boolean
    }
  | (Partial<MobileBrowserTab> & { type: 'browser'; id: string })
  | {
      type: 'agent-session'
      id: string
      title?: string
      sessionId?: string
      agent?: string
      forked?: true
      chatStatus?: unknown
      unread?: true
      isActive?: boolean
    }

export function mobileTerminalThemesEqual(
  left: RuntimeMobileTerminalTheme | null | undefined,
  right: RuntimeMobileTerminalTheme | null | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right || left.mode !== right.mode) {
    return false
  }
  const leftColors = left.theme as Readonly<Record<string, unknown>>
  const rightColors = right.theme as Readonly<Record<string, unknown>>
  for (const color in leftColors) {
    if (
      Object.hasOwn(leftColors, color) &&
      (!Object.hasOwn(rightColors, color) || leftColors[color] !== rightColors[color])
    ) {
      return false
    }
  }
  for (const color in rightColors) {
    if (Object.hasOwn(rightColors, color) && !Object.hasOwn(leftColors, color)) {
      return false
    }
  }
  return true
}

export function mobileSessionTabsEqual(
  a: readonly MobileSessionTabLike[],
  b: readonly MobileSessionTabLike[]
): boolean {
  return a.length === b.length && a.every((tab, index) => mobileSessionTabEqual(tab, b[index]))
}

export function mobileFileTabsReadSameDocument(
  a: Pick<
    Extract<MobileSessionTabLike, { type: 'file' }>,
    'relativePath' | 'diffSource' | 'oldPath' | 'stagedInSubmodule'
  >,
  b: Pick<
    Extract<MobileSessionTabLike, { type: 'file' }>,
    'relativePath' | 'diffSource' | 'oldPath' | 'stagedInSubmodule'
  >
): boolean {
  return (
    a.relativePath === b.relativePath &&
    a.diffSource === b.diffSource &&
    a.oldPath === b.oldPath &&
    a.stagedInSubmodule === b.stagedInSubmodule
  )
}

function mobileSessionTabEqual(
  a: MobileSessionTabLike,
  b: MobileSessionTabLike | undefined
): boolean {
  if (!b || a.type !== b.type || a.id !== b.id || a.isPinned !== b.isPinned) {
    return false
  }
  if (a.title !== b.title || a.isActive !== b.isActive) {
    return false
  }
  switch (a.type) {
    case 'terminal':
      return (
        b.type === 'terminal' &&
        a.parentTabId === b.parentTabId &&
        a.leafId === b.leafId &&
        a.parentLayout?.activeLeafId === b.parentLayout?.activeLeafId &&
        a.status === b.status &&
        a.terminal === b.terminal &&
        a.ptyId === b.ptyId &&
        a.incarnationId === b.incarnationId &&
        a.launchDraft === b.launchDraft &&
        a.launchDraftCreatedAt === b.launchDraftCreatedAt &&
        // Names decide whether the title is agent evidence, so a name-only change must re-render.
        a.customTitle === b.customTitle &&
        a.quickCommandLabel === b.quickCommandLabel &&
        a.aiVaultTitle?.title === b.aiVaultTitle?.title &&
        a.generatedTitle === b.generatedTitle &&
        a.unread === b.unread &&
        JSON.stringify([a.agentStatus, a.nativeChatIdentity, a.appliedSessionOptions]) ===
          JSON.stringify([b.agentStatus, b.nativeChatIdentity, b.appliedSessionOptions]) &&
        mobileTerminalThemesEqual(a.terminalTheme, b.terminalTheme)
      )
    case 'markdown':
      return (
        b.type === 'markdown' &&
        a.filePath === b.filePath &&
        a.relativePath === b.relativePath &&
        a.isDirty === b.isDirty &&
        a.documentVersion === b.documentVersion
      )
    case 'file':
      return (
        b.type === 'file' &&
        a.filePath === b.filePath &&
        mobileFileTabsReadSameDocument(a, b) &&
        a.language === b.language &&
        a.isDirty === b.isDirty
      )
    case 'browser':
      return (
        b.type === 'browser' &&
        a.browserWorkspaceId === b.browserWorkspaceId &&
        a.browserPageId === b.browserPageId &&
        a.url === b.url &&
        a.loading === b.loading &&
        browserLoadErrorsEqual(a.loadError, b.loadError) &&
        a.canGoBack === b.canGoBack &&
        a.canGoForward === b.canGoForward &&
        a.faviconUrl === b.faviconUrl &&
        a.browserProfileId === b.browserProfileId &&
        a.clientHost?.deviceName === b.clientHost?.deviceName &&
        a.clientHost?.offline === b.clientHost?.offline &&
        a.certificateFailure?.challengeId === b.certificateFailure?.challengeId &&
        a.certificateFailure?.canProceed === b.certificateFailure?.canProceed
      )
    case 'agent-session':
      return (
        b.type === 'agent-session' &&
        a.sessionId === b.sessionId &&
        a.agent === b.agent &&
        a.forked === b.forked &&
        a.unread === b.unread &&
        JSON.stringify(a.chatStatus ?? null) === JSON.stringify(b.chatStatus ?? null)
      )
  }
}

// Partial snapshots own live fields; omitted theme and host pane identity retain the known values.
function mergeTerminalSnapshotWithKnownRecord(
  snapshot: TerminalRecord,
  known: TerminalRecord
): TerminalRecord {
  return {
    ...snapshot,
    terminalTheme: snapshot.terminalTheme ?? known.terminalTheme,
    agentIdentity: snapshot.agentIdentity ?? known.agentIdentity
  }
}

export function mergeTerminalRecordsByCurrentOrder(
  terminalTabs: TerminalRecord[],
  currentTerminals: TerminalRecord[]
): TerminalRecord[] {
  if (currentTerminals.length === 0) {
    return terminalTabs
  }
  const terminalTabsByHandle = new Map(terminalTabs.map((tab) => [tab.handle, tab]))
  const currentHandles = new Set(currentTerminals.map((terminal) => terminal.handle))
  return [
    ...currentTerminals.map((terminal) => {
      const snapshotTerminal = terminalTabsByHandle.get(terminal.handle)
      return snapshotTerminal
        ? mergeTerminalSnapshotWithKnownRecord(snapshotTerminal, terminal)
        : terminal
    }),
    ...terminalTabs.filter((terminal) => !currentHandles.has(terminal.handle))
  ]
}

// Partial tabs only justify an inventory sweep, never pruning; parked/orphaned handles legitimately lack tabs and must not force fast polling.
export function hasConnectedTerminalAbsentFromSessionTabs(
  currentTerminals: readonly TerminalRecord[],
  tabs: readonly MobileSessionTabLike[]
): boolean {
  const tabbable = currentTerminals.filter(
    (terminal) => terminal.connected === true && terminal.orphaned !== true
  )
  if (tabbable.length === 0) {
    return false
  }
  const tabHandles = new Set(
    getTerminalRecordsFromSessionTabs(tabs).map((terminal) => terminal.handle)
  )
  return tabbable.some((terminal) => !tabHandles.has(terminal.handle))
}

export function getTerminalRecordsFromSessionTabs(
  tabs: readonly MobileSessionTabLike[]
): TerminalRecord[] {
  return tabs.flatMap((tab): TerminalRecord[] => {
    if (tab.type !== 'terminal' || typeof tab.terminal !== 'string') {
      return []
    }
    return [
      {
        handle: tab.terminal,
        title: tab.title || translate('session.terminalRecords.defaultTitle', 'Terminal'),
        terminalTheme: tab.terminalTheme,
        isActive: tab.isActive === true,
        connected: true
      }
    ]
  })
}

export function mergeTerminalListWithKnownRecords(
  terminalList: TerminalRecord[],
  currentTerminals: TerminalRecord[],
  sessionTabs: readonly MobileSessionTabLike[]
): TerminalRecord[] {
  const currentTerminalsByHandle = new Map(
    currentTerminals.map((terminal) => [terminal.handle, terminal])
  )
  const sessionTerminalsByHandle = new Map(
    getTerminalRecordsFromSessionTabs(sessionTabs).map((terminal) => [terminal.handle, terminal])
  )
  return terminalList.map((terminal) => {
    const sessionTerminal = sessionTerminalsByHandle.get(terminal.handle)
    const currentTerminal = currentTerminalsByHandle.get(terminal.handle)
    // Keep richer themes absent from terminal.list so polling cannot reset the WebView.
    return {
      ...terminal,
      // The session tab names this pane itself; terminal.list may carry the tab's name for every pane.
      title: sessionTerminal?.title ?? terminal.title,
      terminalTheme:
        sessionTerminal?.terminalTheme ?? currentTerminal?.terminalTheme ?? terminal.terminalTheme
    }
  })
}

export function terminalRecordsEqual(
  a: readonly TerminalRecord[],
  b: readonly TerminalRecord[]
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (terminal, index) =>
        terminal.handle === b[index]?.handle &&
        terminal.title === b[index]?.title &&
        mobileTerminalThemesEqual(terminal.terminalTheme, b[index]?.terminalTheme) &&
        terminal.isActive === b[index]?.isActive &&
        terminal.agentIdentity === b[index]?.agentIdentity
    )
  )
}
