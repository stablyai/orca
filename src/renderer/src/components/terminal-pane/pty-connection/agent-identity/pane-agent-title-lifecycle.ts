import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneAgentTurn, PaneSessionBase } from '../pane-session-field-groups'
import type { TerminalBellCompletionArbitration } from '../notifications/terminal-bell-completion-arbitration'
import type { AgentIdleEdgeMeta } from '../../../../../../shared/terminal/output/terminal-output-side-effects'
import {
  idleEdgeSettledAtRest,
  isClaudeIdleEdge
} from '@/components/terminal-pane/agent-status/agent-idle-edge'
import { isClaudeAgent as isClaudeAgentDefault } from '../../../../../../shared/agent-status/title/agent-title-identity'
import {
  canStartPromptCacheCountdown,
  getClaudeHookRestStartedAt,
  isLeadTurnEndedUnderChildWork,
  shouldMarkPromptCacheRequestedOnWorkingTitle
} from '@/store/terminals/prompt-cache-timer'
import { useAppStore } from '@/store/index'

export type PaneAgentTitleLifecycle = {
  onAgentBecameIdle: (title: string, meta?: AgentIdleEdgeMeta) => void
  onAgentBecameWorking: () => void
  onAgentExited: () => void
}

type PaneAgentTitleLifecycleSession = PaneSessionBase &
  PaneAgentTurn &
  PaneAgentTitleLifecycle &
  TerminalBellCompletionArbitration &
  Pick<
    ConnectPanePtySession,
    | 'preserveSuppressedTitleSideEffects'
    | 'suppressNativeWindowsIdleCodexFocusReports'
    | 'clearCommandInferredPaneAgent'
    | 'requestKnownWindowsShiftEnterReconfirmation'
    | 'clearTitleOnlyInterruptTimer'
    | 'getLivePaneAgentTitle'
    | 'lastObservedRawTitle'
  >

export function installPaneAgentTitleLifecycle(session: PaneAgentTitleLifecycleSession): void {
  // Completion must mark durable pane attention even without BEL; delayed BEL dispatch and main dedup prevent duplicate OS notices.
  session.onAgentBecameIdle = (title: string, meta?: AgentIdleEdgeMeta): void => {
    // Stale-title expiry is not observed completion; clear session state without announcing a merely paused agent.
    if (meta?.staleWorkingTitleClear) {
      session.deps.setCacheTimerStartedAt(session.cacheKey, null)
      return
    }
    const currentState = useAppStore.getState()
    const activeHookStatus = currentState.agentStatusByPaneKey.get(session.cacheKey)
    if (session.shouldSuppressTitleCompletionForFreshHook(title, activeHookStatus)) {
      // Idle titles can appear mid-tool while hooks still own an active turn, except when only child work holds the row open.
      if (
        isClaudeIdleEdge(title, activeHookStatus) &&
        isLeadTurnEndedUnderChildWork(activeHookStatus) &&
        canStartPromptCacheCountdown(
          currentState.cacheTimerByKey[session.cacheKey],
          activeHookStatus
        )
      ) {
        session.deps.setCacheTimerStartedAt(
          session.cacheKey,
          getClaudeHookRestStartedAt(activeHookStatus) ?? Date.now()
        )
      }
      if (activeHookStatus) {
        session.preserveSuppressedTitleSideEffects(title, activeHookStatus)
      }
      return
    }
    if (
      isClaudeIdleEdge(title, activeHookStatus) &&
      canStartPromptCacheCountdown(currentState.cacheTimerByKey[session.cacheKey], activeHookStatus)
    ) {
      session.deps.setCacheTimerStartedAt(
        session.cacheKey,
        getClaudeHookRestStartedAt(activeHookStatus) ?? Date.now()
      )
    }
    if (idleEdgeSettledAtRest(title, meta)) {
      session.setFocusReportSuppressionForAgentCompletion(title, activeHookStatus?.agentType)
    }
    if (session.syncAgentTaskCompleteTrackingEnabled()) {
      session.agentCompletionCoordinator.observeClassifiedTitleCompletion(title)
    }
    // Reset cursor style after idle; negotiated keyboard modes remain owned by the live application.
    session.queueAgentIdleTerminalModeReset()
  }
  session.onAgentBecameWorking = (): void => {
    session.suppressNativeWindowsIdleCodexFocusReports = false
    session.clearSuppressedTitleSideEffects()
    if (session.syncAgentTaskCompleteTrackingEnabled()) {
      session.requiresFreshWorkingForAgentTaskCompleteNotification = false
      session.agentCompletionCoordinator.observeTitleWorking()
    }
    // New API calls refresh cache TTL; record request evidence only for eligible Claude panes.
    const currentState = useAppStore.getState()
    if (
      shouldMarkPromptCacheRequestedOnWorkingTitle({
        title: session.lastObservedRawTitle ?? session.getLivePaneAgentTitle(),
        activeHookStatus: currentState.agentStatusByPaneKey.get(session.cacheKey),
        isClaudeTitle: session.deps.isClaudeAgent ?? isClaudeAgentDefault
      })
    ) {
      session.deps.setCacheTimerStartedAt(session.cacheKey, 'requested')
    }
    session.clearPendingAgentTaskCompleteNotification()
    if (session.pendingTerminalBellNotification) {
      session.scheduleTerminalBellNotification()
    }
  }
  session.onAgentExited = (): void => {
    // Transient reconnect ineligibility cannot prevent authoritative shell-title exit from native chat.
    session.deps.onAgentExitedRef.current(session.pane.leafId)
    session.clearSuppressedTitleSideEffects()
    session.clearCommandInferredPaneAgent()
    session.requestKnownWindowsShiftEnterReconfirmation({ retainPending: false })
    // Clear cache countdown when title returns to shell; process/PTY lifecycle owns actual agent-row removal.
    session.lastObservedRawTitle = null
    session.deps.setCacheTimerStartedAt(session.cacheKey, null)
    session.clearTitleOnlyInterruptTimer()
    // Why: title reversion alone is not process death. The process/PTY tracker
    // owns removing agent rows when the TUI actually exits.
  }
}
