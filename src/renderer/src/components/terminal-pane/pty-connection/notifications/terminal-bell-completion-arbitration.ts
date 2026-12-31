import { captureNotificationTransportOwner } from '@/attention/notification-subject-owner'
import { isSnoozedFinishBell } from '@/components/sidebar/threads/snooze/is-snoozed-finish'
import { hasPendingHookLaneCompletion } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { useAppStore } from '@/store/index'
import { isFreshNonDoneAgentStatus } from '#shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { resolveCompatibleAgentTypeForOwner } from '#shared/agent-status/title/agent-title-owner'
import type {
  AgentCompletionDispatchMeta,
  AgentCompletionStatusSnapshot
} from '../../agent-completion/agent-completion-coordinator-types'
import {
  AGENT_TASK_COMPLETE_NOTIFICATION_GRACE_MS,
  AGENT_TASK_COMPLETE_NOTIFICATION_MAX_WAIT_MS,
  canDispatchAgentNotificationAfterGrace
} from '../../notifications/agent-task-complete-policy'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import {
  isAgentTaskCompleteNotificationEnabled,
  isAgentTaskCompleteTrackingEnabled,
  subscribeAgentTaskCompleteTrackingEnabled
} from './agent-task-complete-settings'

type TerminalBellCompletionArbitrationSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'agentCompletionCoordinator'>

type CompletionNotificationOptions = {
  allowDoneDetailAfterGrace?: boolean
  agentStatusSnapshot?: AgentCompletionStatusSnapshot
  agentCompletionSource?: AgentCompletionDispatchMeta['source']
}

/** Picks the one OS notification an output burst earns: the agent's finished turn, or else its bell. */
export class TerminalBellCompletionArbitration {
  private bellPending = false
  private bellTimer: ReturnType<typeof setTimeout> | null = null
  private hookOwnedIdleAbsorbsBell = false
  private completionGraceTimer: ReturnType<typeof setTimeout> | null = null
  private completionMaxTimer: ReturnType<typeof setTimeout> | null = null
  private unsubscribeCompletionStatus: (() => void) | null = null
  private completionGeneration = 0
  private wasTrackingEnabled = isAgentTaskCompleteTrackingEnabled()
  private requiresFreshWorking = !this.wasTrackingEnabled
  private wasOsNotificationEnabled = isAgentTaskCompleteNotificationEnabled()
  private readonly unsubscribeSettings: () => void

  constructor(private readonly session: TerminalBellCompletionArbitrationSession) {
    this.unsubscribeSettings = subscribeAgentTaskCompleteTrackingEnabled(() => {
      if (this.syncTrackingEnabled()) {
        session.agentCompletionCoordinator.startProcessTracking()
      }
    })
  }

  // BEL raises attention and OS notification; replay resets stale focus-report modes so shell clicks cannot generate false bells (src/shared/terminal/protocol/input-modes/terminal-mode-reset-profiles.ts).
  noteBell(): void {
    const { session } = this
    // Treat standalone restored-session BEL as authoritative output; any suppression belongs in explicit notification policy.
    if (!isSnoozedFinishBell(session.deps.worktreeId, session.cacheKey)) {
      session.deps.markTerminalBell({
        worktreeId: session.deps.worktreeId,
        tabId: session.deps.tabId,
        paneKey: session.cacheKey,
        workspaceOwner: captureNotificationTransportOwner(session.transport)
      })
    }
    // Delay BEL’s OS notice so a same-burst title completion can win the shared cooldown.
    if (this.hookOwnedIdleAbsorbsBell) {
      return
    }
    this.bellPending = true
    if (!this.hasPendingCompletion()) {
      this.scheduleBell()
    }
  }

  /** The completion a bell was waiting on will not come, so the bell gets its own notice. */
  releasePendingBell(): void {
    if (this.bellPending) {
      this.scheduleBell()
    }
  }

  /** Hook-owned idle absorbs the burst’s current or late BEL through the completion max wait, like claimed title completion. */
  absorbBellForHookOwnedIdle(): void {
    if (this.hasPendingCompletion()) {
      return
    }
    this.cancelBell()
    this.hookOwnedIdleAbsorbsBell = true
    // Why: main's claimed completion stayed pending on a `done` row for its whole max wait.
    this.completionMaxTimer = setTimeout(() => {
      this.completionMaxTimer = null
      this.hookOwnedIdleAbsorbsBell = false
    }, AGENT_TASK_COMPLETE_NOTIFICATION_MAX_WAIT_MS)
  }

  /** Re-reads the settings, applies what a change drops or releases, and says whether completions are tracked. */
  syncTrackingEnabled(): boolean {
    const enabled = isAgentTaskCompleteTrackingEnabled()
    const osNotificationsEnabled = isAgentTaskCompleteNotificationEnabled()
    if (!osNotificationsEnabled && this.wasOsNotificationEnabled) {
      this.releasePendingBell()
    }
    if (!enabled && this.wasTrackingEnabled) {
      // Disabling all completion consumers drops pending alerts but preserves accepted-hook lifecycle state.
      this.completionGeneration += 1
      this.requiresFreshWorking = true
      this.clearPendingCompletion()
      this.releasePendingBell()
    } else if (enabled && !this.wasTrackingEnabled) {
      // Require fresh work after re-enable so an idle event cannot announce work observed while notifications were disabled.
      this.requiresFreshWorking = true
    }
    this.wasTrackingEnabled = enabled
    this.wasOsNotificationEnabled = osNotificationsEnabled
    return enabled
  }

  /** The agent started work while tracked, so its next finished turn may notify. */
  noteFreshWorking(): void {
    this.requiresFreshWorking = false
  }

  scheduleCompletion(title: string, options: CompletionNotificationOptions = {}): void {
    if (!this.syncTrackingEnabled() || this.requiresFreshWorking) {
      return
    }
    this.clearPendingCompletion()
    let graceElapsed = false
    const generationAtSchedule = this.completionGeneration
    const statusAtSchedule = this.readAgentStatus()
    const hasNewerActiveHookStatus = (): boolean =>
      options.agentCompletionSource === 'process-exit' &&
      isNewerActiveStatus(this.readAgentStatus(), statusAtSchedule)

    const dispatch = (): void => {
      this.clearPendingCompletion()
      if (
        generationAtSchedule !== this.completionGeneration ||
        !this.syncTrackingEnabled() ||
        hasNewerActiveHookStatus()
      ) {
        return
      }
      this.dispatchCompletion(title, options)
    }

    const dispatchIfDetailed = (): void => {
      if (hasNewerActiveHookStatus()) {
        // A replaced active row belongs to a newer turn than the confirmed exit captured before the delay.
        this.clearPendingCompletion()
        return
      }
      if (graceElapsed && canDispatchAgentNotificationAfterGrace(this.readAgentStatus(), options)) {
        dispatch()
      }
    }

    this.unsubscribeCompletionStatus = useAppStore.subscribe(dispatchIfDetailed)
    this.completionGraceTimer = setTimeout(() => {
      this.completionGraceTimer = null
      graceElapsed = true
      dispatchIfDetailed()
    }, AGENT_TASK_COMPLETE_NOTIFICATION_GRACE_MS)
    // Bound notification wait because some agents never publish assistant text through hooks.
    this.completionMaxTimer = setTimeout(dispatch, AGENT_TASK_COMPLETE_NOTIFICATION_MAX_WAIT_MS)
  }

  clearPendingCompletion(): void {
    if (this.completionGraceTimer !== null) {
      clearTimeout(this.completionGraceTimer)
      this.completionGraceTimer = null
    }
    if (this.completionMaxTimer !== null) {
      clearTimeout(this.completionMaxTimer)
      this.completionMaxTimer = null
    }
    this.hookOwnedIdleAbsorbsBell = false
    if (this.unsubscribeCompletionStatus !== null) {
      this.unsubscribeCompletionStatus()
      this.unsubscribeCompletionStatus = null
    }
  }

  cancelPending(): void {
    this.clearPendingCompletion()
    this.cancelBell()
  }

  dispose(): void {
    this.unsubscribeSettings()
  }

  private hasPendingCompletion(): boolean {
    return (
      isAgentTaskCompleteNotificationEnabled() &&
      (this.session.agentCompletionCoordinator.hasPendingHookDoneCompletion() ||
        this.completionGraceTimer !== null ||
        this.completionMaxTimer !== null ||
        this.unsubscribeCompletionStatus !== null)
    )
  }

  private scheduleBell(): void {
    if (this.bellTimer !== null) {
      return
    }
    this.bellTimer = setTimeout(() => {
      this.bellTimer = null
      this.settleBell()
    }, AGENT_TASK_COMPLETE_NOTIFICATION_GRACE_MS)
  }

  private settleBell(): void {
    const { session } = this
    if (session.disposed) {
      this.bellPending = false
      return
    }
    if (this.hasPendingCompletion()) {
      return
    }
    this.bellPending = false
    // Why: the hook lane's pending Done announces this burst's turn end, superseding the BEL as a pane completion does.
    if (
      isAgentTaskCompleteNotificationEnabled() &&
      hasPendingHookLaneCompletion(session.cacheKey, session.transport.getPtyId())
    ) {
      return
    }
    session.deps.dispatchNotification({
      source: 'terminal-bell',
      paneKey: session.cacheKey,
      ptyId: session.transport.getPtyId(),
      workspaceOwner: captureNotificationTransportOwner(session.transport)
    })
  }

  private cancelBell(): void {
    this.bellPending = false
    if (this.bellTimer !== null) {
      clearTimeout(this.bellTimer)
      this.bellTimer = null
    }
  }

  private dispatchCompletion(title: string, options: CompletionNotificationOptions): void {
    const { session } = this
    if (session.disposed) {
      return
    }
    // Use shared dispatch so stale completions are rejected before marking pane attention.
    this.cancelBell()
    session.deps.dispatchNotification({
      source: 'agent-task-complete',
      terminalTitle: title,
      paneKey: session.cacheKey,
      ptyId: session.transport.getPtyId(),
      workspaceOwner: captureNotificationTransportOwner(session.transport),
      ...(options.agentCompletionSource
        ? { agentCompletionSource: options.agentCompletionSource }
        : {}),
      ...(options.agentStatusSnapshot ? { agentStatusSnapshot: options.agentStatusSnapshot } : {})
    })
  }

  private readAgentStatus(): AgentStatusEntry | undefined {
    return useAppStore.getState().agentStatusByPaneKey.get(this.session.cacheKey)
  }
}

function isNewerActiveStatus(
  current: AgentStatusEntry | undefined,
  scheduled: AgentStatusEntry | undefined
): boolean {
  if (current === undefined || !isFreshNonDoneAgentStatus(current)) {
    return false
  }
  return (
    !scheduled ||
    current.state !== scheduled.state ||
    current.stateStartedAt !== scheduled.stateStartedAt ||
    isDifferentKnownAgent(current.agentType, scheduled.agentType)
  )
}

function isDifferentKnownAgent(
  current: AgentStatusEntry['agentType'],
  scheduled: AgentStatusEntry['agentType']
): boolean {
  return Boolean(
    current &&
    scheduled &&
    current !== 'unknown' &&
    scheduled !== 'unknown' &&
    resolveCompatibleAgentTypeForOwner(current, scheduled) !== scheduled
  )
}
