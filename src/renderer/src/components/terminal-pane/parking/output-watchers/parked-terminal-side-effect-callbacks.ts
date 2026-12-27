import { isFreshNonDoneAgentStatus } from '#shared/agent-status/contracts/agent-status-freshness'
import { isClaudeAgent } from '../../../../../../shared/agent-status/title/agent-title-identity'
import { isClaudeIdleEdge } from '@/components/terminal-pane/agent-status/agent-idle-edge'
import { readLiveRuntimePaneTitle } from '@/store/keyed-subscriptions/live-tab-title-store'
import {
  canStartPromptCacheCountdown,
  getClaudeHookRestStartedAt,
  isLeadTurnEndedUnderChildWork,
  shouldMarkPromptCacheRequestedOnWorkingTitle
} from '@/store/terminals/prompt-cache-timer'
import type { AgentIdleEdgeMeta } from '../../../../../../shared/terminal/output/terminal-output-side-effects'
import type { NotificationWorkspaceOwner } from '../../../../../../shared/notifications/notification-source'
import { useAppStore } from '@/store/index'
import {
  AGENT_TASK_COMPLETE_NOTIFICATION_GRACE_MS,
  AGENT_TASK_COMPLETE_NOTIFICATION_MAX_WAIT_MS,
  isAgentTaskCompleteOsNotificationEnabledFromState,
  isAgentTaskCompleteTrackingEnabledFromState
} from '../../notifications/agent-task-complete-policy'
import { dispatchTerminalNotification } from '../../notifications/dispatch-terminal-notification'
import { hasPendingHookLaneCompletion } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { hookLaneTitleTurnEndEvidence } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-turn-end-ownership'

// Why: keep the live path's BEL-vs-completion race window so notification behavior is identical whether a tab is parked or mounted.
const PARKED_NOTIFICATION_GRACE_MS = AGENT_TASK_COMPLETE_NOTIFICATION_GRACE_MS

type StoreState = ReturnType<typeof useAppStore.getState>

function isAgentTaskCompleteOsNotificationEnabled(state: StoreState): boolean {
  return isAgentTaskCompleteOsNotificationEnabledFromState(state)
}

function isAgentTaskCompleteTrackingEnabled(state: StoreState): boolean {
  return isAgentTaskCompleteTrackingEnabledFromState(state)
}

export function createParkedTerminalSideEffectCallbacks(args: {
  ptyId: string
  tabId: string
  worktreeId: string
  paneId: number
  paneKey: string
  drivesTabTitle: boolean
  workspaceOwner?: NotificationWorkspaceOwner
  isCycleActive: () => boolean
  markRuntimeTitleWritten: () => void
}) {
  const {
    ptyId,
    tabId,
    worktreeId,
    paneId,
    paneKey,
    drivesTabTitle,
    workspaceOwner,
    isCycleActive,
    markRuntimeTitleWritten
  } = args

  let pendingBellNotification = false
  let bellNotificationTimer: ReturnType<typeof setTimeout> | null = null
  let agentTaskCompleteTimer: ReturnType<typeof setTimeout> | null = null
  let ownedIdleTimer: ReturnType<typeof setTimeout> | null = null
  let lastObservedRawTitle: string | null = null

  const clearBellNotificationTimer = (): void => {
    if (bellNotificationTimer !== null) {
      clearTimeout(bellNotificationTimer)
      bellNotificationTimer = null
    }
  }

  const clearAgentTaskCompleteTimer = (): void => {
    if (agentTaskCompleteTimer !== null) {
      clearTimeout(agentTaskCompleteTimer)
      agentTaskCompleteTimer = null
    }
    if (ownedIdleTimer !== null) {
      clearTimeout(ownedIdleTimer)
      ownedIdleTimer = null
    }
  }

  // Why: a BEL OS notification only yields when the pending completion would itself produce an OS notification (live-path parity).
  const hasPendingAgentTaskCompleteNotification = (): boolean =>
    agentTaskCompleteTimer !== null &&
    isAgentTaskCompleteOsNotificationEnabled(useAppStore.getState())

  const scheduleTerminalBellNotification = (): void => {
    if (bellNotificationTimer !== null) {
      return
    }
    bellNotificationTimer = setTimeout(() => {
      bellNotificationTimer = null
      if (!isCycleActive()) {
        pendingBellNotification = false
        return
      }
      if (hasPendingAgentTaskCompleteNotification()) {
        return
      }
      pendingBellNotification = false
      // Why: the hook lane's pending Done announces this burst's turn end, superseding the BEL as a pane completion does.
      if (
        hasPendingHookLaneCompletion(paneKey, ptyId) &&
        isAgentTaskCompleteOsNotificationEnabled(useAppStore.getState())
      ) {
        return
      }
      dispatchTerminalNotification(worktreeId, {
        source: 'terminal-bell',
        paneKey,
        ptyId,
        workspaceOwner
      })
    }, PARKED_NOTIFICATION_GRACE_MS)
  }

  // Byte mode and fact mode share policy so switching authority preserves behavior.
  const callbacks = {
    onTitleChange: (title: string, rawTitle?: string): void => {
      if (!isCycleActive()) {
        return
      }
      markRuntimeTitleWritten()
      lastObservedRawTitle = rawTitle ?? title
      useAppStore.getState().setRuntimePaneTitle(tabId, paneId, title, {
        alsoTabTitle: drivesTabTitle,
        ...(rawTitle !== undefined ? { rawTitle } : {})
      })
    },
    onBell: (): void => {
      if (!isCycleActive()) {
        return
      }
      useAppStore.getState().markTerminalBell({ worktreeId, tabId, paneKey, workspaceOwner })
      // Why: agents emit BEL in the same burst as working→idle, so delay only the OS notification to let the richer completion notification win.
      pendingBellNotification = true
      if (!hasPendingAgentTaskCompleteNotification()) {
        scheduleTerminalBellNotification()
      }
    },
    onAgentBecameIdle: (title: string, meta?: AgentIdleEdgeMeta): void => {
      if (!isCycleActive()) {
        return
      }
      // Stale-title expiry clears state without granting unobserved completion to a paused agent.
      if (meta?.staleWorkingTitleClear) {
        useAppStore.getState().setCacheTimerStartedAt(paneKey, null)
        return
      }
      const currentState = useAppStore.getState()
      const activeHookStatus = currentState.agentStatusByPaneKey.get(paneKey)
      const hookOwnsActiveLeadTurn =
        activeHookStatus?.agentType === 'claude' &&
        isFreshNonDoneAgentStatus(activeHookStatus) &&
        !isLeadTurnEndedUnderChildWork(activeHookStatus)
      if (
        !hookOwnsActiveLeadTurn &&
        isClaudeIdleEdge(title, activeHookStatus) &&
        canStartPromptCacheCountdown(currentState.cacheTimerByKey[paneKey], activeHookStatus)
      ) {
        currentState.setCacheTimerStartedAt(
          paneKey,
          getClaudeHookRestStartedAt(activeHookStatus) ?? Date.now()
        )
      }
      if (!isAgentTaskCompleteTrackingEnabled(currentState)) {
        return
      }
      clearAgentTaskCompleteTimer()
      agentTaskCompleteTimer = setTimeout(() => {
        agentTaskCompleteTimer = null
        if (!isCycleActive()) {
          return
        }
        // Why: completion supersedes a concurrent BEL so each burst yields exactly one OS notification (live-path parity).
        pendingBellNotification = false
        clearBellNotificationTimer()
        const evidence = (): 'identified' | 'ambiguous' | null => {
          const foreground = useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]?.agent
          return hookLaneTitleTurnEndEvidence(paneKey, ptyId, title, foreground ?? null)
        }
        const dispatchIdleCompletion = (): void => {
          dispatchTerminalNotification(worktreeId, {
            source: 'agent-task-complete',
            terminalTitle: title,
            paneKey,
            ptyId,
            workspaceOwner
          })
        }
        if (evidence() !== 'identified') {
          dispatchIdleCompletion()
          return
        }
        // Why: as on a mounted pane, an end the host then calls ambiguous keeps main's title completion.
        ownedIdleTimer = setTimeout(() => {
          ownedIdleTimer = null
          if (isCycleActive() && evidence() === 'ambiguous') {
            dispatchIdleCompletion()
          }
        }, AGENT_TASK_COMPLETE_NOTIFICATION_MAX_WAIT_MS - PARKED_NOTIFICATION_GRACE_MS)
      }, PARKED_NOTIFICATION_GRACE_MS)
    },
    onAgentBecameWorking: (): void => {
      if (!isCycleActive()) {
        return
      }
      // Record request evidence only for eligible Claude panes.
      const currentState = useAppStore.getState()
      if (
        shouldMarkPromptCacheRequestedOnWorkingTitle({
          title:
            lastObservedRawTitle ??
            readLiveRuntimePaneTitle(currentState.runtimePaneTitlesByTabId, tabId, paneId),
          activeHookStatus: currentState.agentStatusByPaneKey.get(paneKey),
          isClaudeTitle: isClaudeAgent
        })
      ) {
        currentState.setCacheTimerStartedAt(paneKey, 'requested')
      }
      clearAgentTaskCompleteTimer()
      if (pendingBellNotification) {
        scheduleTerminalBellNotification()
      }
    },
    onAgentExited: (): void => {
      if (!isCycleActive()) {
        return
      }
      // Why: title reverting to a plain shell means the agent session ended; clear the countdown so it doesn't survive in the sidebar while parked.
      lastObservedRawTitle = null
      useAppStore.getState().setCacheTimerStartedAt(paneKey, null)
    }
  }

  return {
    callbacks,
    clearTimers: (): void => {
      clearBellNotificationTimer()
      clearAgentTaskCompleteTimer()
      pendingBellNotification = false
    }
  }
}
