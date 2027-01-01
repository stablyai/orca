import {
  focusedAutoAckTabIds,
  onScreenWorkspaceIds,
  resolveAutoAckTabTargets,
  type AutoAckTabTarget
} from './agent-auto-ack-targets'
import {
  captureAgentSubjectReads,
  sameStructuredReadTarget,
  type AgentSubjectRead,
  type StructuredSubjectRead
} from '@/attention/agent-subject-read-actions'
import {
  createAutoAckPresenceCheck,
  isPresenceConfirmed,
  notePresence,
  setPresenceGated
} from './agent-auto-ack-presence'
import type { AppState } from '@/store/types'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import {
  acknowledgeViewedAutoAckTarget,
  readAgentAttentionTurnRecords,
  surfaceForAutoAckTarget
} from './agent-auto-ack-surfaces'
import {
  computeAgentAcknowledgementTargets,
  computeLapsedManualUnreadProtections
} from '@/attention/agent-attention-acknowledgement'
import {
  isWorkspaceFlagSet,
  onScreenHostId
} from '@/store/slices/workspace-attention/workspace-unread-flag-reads'
import {
  isTabMarkedUnreadByUser,
  paneKeyTabId
} from '@/store/slices/workspace-attention/workspace-live-markers'
import { chatPaneAddressTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { isOrcaWindowForegroundFocused } from '@/attention/orca-window-foreground-focus'
import type { ClientWorkspaceViewReporter } from './client-workspace-view-report'

type ScanStore = {
  getState: () => AppState
  subscribe: (listener: () => void) => () => void
}

/**
 * The window the scan runs in. Window visibility+focus is read from the real document (the
 * characterization fixture stubs it), so marking and the scan share one window check.
 */
type OnScreenAttentionEnvironment = {
  /** Null where there is no native idle query (browsers): the window gate stands alone. */
  readDesktopAway: (() => Promise<boolean | undefined>) | null
  subscribeStructuredViews: (onView: (view: StructuredSubjectRead) => void) => () => void
  /** `onRescan`: visibility/focus changed. `onInput`: trusted input proves presence. */
  subscribePresenceSignals: (onRescan: () => void, onInput: () => void) => () => void
  /** Where the owning hosts raise the unread flag, they learn what this window shows. */
  viewReporter?: ClientWorkspaceViewReporter
}

function hasMarkersOnScreen(
  s: AppState,
  targets: readonly AutoAckTabTarget[],
  returnedTabIds: ReadonlySet<string>
): boolean {
  // A chat's pane keys name its conversation address; its tab id may be another chat's address.
  const paneTabIds = new Set(
    targets.map(({ tabId, sessionId }) =>
      sessionId === undefined ? tabId : chatPaneAddressTabId(sessionId)
    )
  )
  const onScreen = (paneKey: string): boolean => paneTabIds.has(paneKeyTabId(paneKey) ?? '')
  return (
    targets.some(
      ({ tabId }) =>
        Boolean(s.unreadTerminalTabs[tabId]) &&
        (returnedTabIds.has(tabId) || !isTabMarkedUnreadByUser(s, tabId))
    ) || Object.keys(s.unreadAgentCompletionPanes).some(onScreen)
  )
}

/** Visible/focused/present users acknowledge every visible live target and unread flag. */
export function startOnScreenAttentionScan(
  store: ScanStore,
  env: OnScreenAttentionEnvironment
): () => void {
  setPresenceGated(env.readDesktopAway !== null)
  // Plain Zustand create has no selector subscription; compare slices manually and start undefined so mount always scans.
  let lastActiveView: unknown = undefined
  let lastActiveTabId: unknown = undefined
  let lastActiveWorktreeId: unknown = undefined
  let lastActiveHostId: unknown = undefined
  let lastActiveGroupIds: unknown = undefined
  let lastGroups: unknown = undefined
  let lastGroupLayouts: unknown = undefined
  let lastAgentStatus: unknown = undefined
  let lastAcknowledged: unknown = undefined
  let lastLayouts: unknown = undefined
  let lastUnreadTerminalTabs: unknown = undefined
  let lastUnreadAgentCompletionPanes: unknown = undefined
  let lastFloatingPanelVisible = false
  let lastStartPageShown = false
  // The screen last read, or null when none has been read since the window or workspace left.
  let lastReadScreenKey: string | null = null
  // That screen's tabs, shown and focused: a change in one split is not a return to the others.
  let lastShownTabIds: ReadonlySet<string> = new Set()
  let lastFocusedTabIds: ReadonlySet<string> = new Set()

  // `force` re-scans after a presence signal the store never sees.
  let pendingPresenceReads: readonly AgentSubjectRead[] | undefined
  const presence = createAutoAckPresenceCheck(
    async () => env.readDesktopAway?.(),
    () => {
      const reads = pendingPresenceReads
      pendingPresenceReads = undefined
      maybeAck({ force: true, presenceConfirmed: true, reads })
    }
  )
  const maybeAck = (options?: {
    force?: boolean
    presenceConfirmed?: boolean
    reads?: readonly AgentSubjectRead[]
    view?: StructuredSubjectRead
  }): void => {
    const s = store.getState()
    // Why both edges: opening puts the floating tab on screen; closing moves the screen back.
    const floatingPanelVisible = selectFloatingWorkspacePanelVisible(s)
    const floatingPanelClosed = !floatingPanelVisible && lastFloatingPanelVisible
    const floatingPanelToggled = floatingPanelVisible !== lastFloatingPanelVisible
    lastFloatingPanelVisible = floatingPanelVisible
    const startPageShown = selectStartPageShown(s)
    const startPageToggled = startPageShown !== lastStartPageShown
    lastStartPageShown = startPageShown
    if (
      !options?.force &&
      !floatingPanelToggled &&
      !startPageToggled &&
      s.activeView === lastActiveView &&
      s.activeTabId === lastActiveTabId &&
      s.activeWorktreeId === lastActiveWorktreeId &&
      s.activeWorkspaceExecutionHostId === lastActiveHostId &&
      s.activeGroupIdByWorktree === lastActiveGroupIds &&
      s.groupsByWorktree === lastGroups &&
      s.layoutByWorktree === lastGroupLayouts &&
      s.agentStatusByPaneKey === lastAgentStatus &&
      s.acknowledgedAgentsByPaneKey === lastAcknowledged &&
      s.terminalLayoutsByTabId === lastLayouts &&
      s.unreadTerminalTabs === lastUnreadTerminalTabs &&
      s.unreadAgentCompletionPanes === lastUnreadAgentCompletionPanes
    ) {
      return
    }

    // Presence signals force a rescan; unrelated writes must not retry an away result.
    lastActiveView = s.activeView
    lastActiveTabId = s.activeTabId
    lastActiveWorktreeId = s.activeWorktreeId
    lastActiveHostId = s.activeWorkspaceExecutionHostId
    lastActiveGroupIds = s.activeGroupIdByWorktree
    lastGroups = s.groupsByWorktree
    lastGroupLayouts = s.layoutByWorktree
    lastAgentStatus = s.agentStatusByPaneKey
    lastAcknowledged = s.acknowledgedAgentsByPaneKey
    lastLayouts = s.terminalLayoutsByTabId
    lastUnreadTerminalTabs = s.unreadTerminalTabs
    lastUnreadAgentCompletionPanes = s.unreadAgentCompletionPanes

    // Why: tab-active only proxies "seen"; gate on window visible+focused so away-time transitions don't silently clear the bold signal.
    const windowFocused = isOrcaWindowForegroundFocused()
    const workspaceIds = windowFocused ? onScreenWorkspaceIds(s) : []
    // An editor, browser or empty workspace has no targets but still reads its flag on arrival.
    const targets = workspaceIds.length === 0 ? [] : resolveAutoAckTabTargets(s)
    env.viewReporter?.update(s, workspaceIds, targets)
    if (workspaceIds.length === 0) {
      lastReadScreenKey = null
      // Switching apps leaves the window, not the tab: a mark on the open tab outlives it.
      if (windowFocused) {
        lastShownTabIds = new Set()
        lastFocusedTabIds = new Set()
      }
      return
    }
    const screenKey = [
      s.activeWorkspaceExecutionHostId,
      ...workspaceIds,
      ...targets.map((target) => `${target.worktreeId}:${target.tabId}`)
    ].join('\n')
    const arrived = screenKey !== lastReadScreenKey
    const shownTabIds = new Set(targets.map(({ tabId }) => tabId))
    const focusedTabIds = new Set(focusedAutoAckTabIds(s))
    const returnedTabIds = new Set([
      ...[...shownTabIds].filter((tabId) => !lastShownTabIds.has(tabId)),
      ...[...focusedTabIds].filter((tabId) => !lastFocusedTabIds.has(tabId))
    ])
    const reads =
      options?.reads ??
      captureAgentSubjectReads(
        targets.flatMap((target) => {
          const key = surfaceForAutoAckTarget(s, target).resolveViewedSubjectKey(target.tabId)
          return key ? [key] : []
        })
      ).map((read) => {
        const view = options?.view
        return view &&
          read.structured?.sessionId === view.sessionId &&
          sameStructuredReadTarget(read.structured.target, view.target)
          ? { ...read, structured: view }
          : read
      })
    if (!options?.presenceConfirmed && !isPresenceConfirmed()) {
      const records = readAgentAttentionTurnRecords(s)
      const hasAttention =
        hasMarkersOnScreen(s, targets, returnedTabIds) ||
        (arrived &&
          workspaceIds.some((workspaceId) =>
            isWorkspaceFlagSet(s, workspaceId, onScreenHostId(s, workspaceId))
          )) ||
        targets.some((target) => {
          const subjectKey = surfaceForAutoAckTarget(s, target).resolveViewedSubjectKey(
            target.tabId
          )
          return (
            computeAgentAcknowledgementTargets(records, subjectKey).length > 0 ||
            (options?.force &&
              reads.some((read) => read.subjectKey === subjectKey && read.structured))
          )
        })
      if (hasAttention) {
        pendingPresenceReads = reads
        presence.request()
        return
      }
    }

    // Why before the writes below: they re-enter this scan synchronously, which must not see an arrival again.
    lastReadScreenKey = screenKey
    lastShownTabIds = shownTabIds
    lastFocusedTabIds = focusedTabIds
    pendingPresenceReads = undefined
    // Only movement to another agent lapses explicit unread protection; empty views or closing the panel alone do not count.
    if (targets.length > 0 && !floatingPanelClosed) {
      const activeSubjectKeys = new Set<string>()
      for (const target of targets) {
        const subjectKey = surfaceForAutoAckTarget(s, target).resolveViewedSubjectKey(target.tabId)
        if (subjectKey) {
          activeSubjectKeys.add(subjectKey)
        }
      }
      // Keep explicit unread for unchanged active subject/turn; another subject or fresh turn lapses it.
      const lapsedProtections = computeLapsedManualUnreadProtections(
        {
          liveTurns: s.agentStatusByPaneKey,
          manuallyUnreadTurnStartedAt: s.manuallyUnreadTurnsByPaneKey
        },
        activeSubjectKeys
      )
      if (lapsedProtections.length > 0) {
        s.clearManuallyUnreadTurns(lapsedProtections)
      }
    }

    const markersRead = hasMarkersOnScreen(store.getState(), targets, returnedTabIds)
    for (const target of targets) {
      // Reread after each acknowledgement: synchronous store re-entry may already have handled later targets.
      acknowledgeViewedAutoAckTarget(store.getState(), target, {
        reads,
        readViewed: options?.force
      })
    }
    store
      .getState()
      .readOnScreenAttention(
        { workspaceIds, targets },
        { screenArrived: arrived, returnedTabIds, markersRead }
      )
  }
  // Why: run once on mount to catch a restored session that already has agents on the visible tab.
  maybeAck({ force: true })
  // Subscribe to all store changes; the ref-equality guard above skips unrelated updates.
  const unsubscribe = store.subscribe(() => maybeAck())
  const stopViews = env.subscribeStructuredViews((view) => maybeAck({ force: true, view }))
  const stopPresenceSignals = env.subscribePresenceSignals(
    () => maybeAck({ force: true }),
    () => {
      notePresence()
      env.viewReporter?.renewPresence()
      // Only parked presence checks need input rescans; otherwise views/store writes already cover the screen.
      if (pendingPresenceReads !== undefined) {
        pendingPresenceReads = undefined
        maybeAck({ force: true, presenceConfirmed: true })
      }
    }
  )
  return () => {
    presence.dispose()
    unsubscribe()
    stopViews()
    stopPresenceSignals()
    setPresenceGated(true)
  }
}
