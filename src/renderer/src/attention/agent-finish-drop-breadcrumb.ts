import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'
import {
  AGENT_FINISH_DROPPED_BREADCRUMB,
  type AgentFinishDropCause
} from '../../../shared/agent-status/contracts/agent-finish-drop-breadcrumb'

export type { AgentFinishDropCause }

/** Every path that drops a finish was silent, so a missing unread could not be traced (#40340). */
export function recordAgentFinishDropped(
  cause: AgentFinishDropCause,
  subject: { workspaceId?: string; paneKey?: string | null }
): void {
  recordRendererCrashBreadcrumb(AGENT_FINISH_DROPPED_BREADCRUMB, {
    cause,
    ...(subject.workspaceId ? { workspaceId: subject.workspaceId } : {}),
    ...(subject.paneKey ? { paneKey: subject.paneKey } : {})
  })
}

/** A finish waiting out its quiet window is lost when its pane's coordinator is pruned. */
export function recordPrunedPendingFinish(
  workspaceId: string,
  paneKey: string,
  coordinator: { hasPendingHookDoneCompletion: () => boolean }
): void {
  if (coordinator.hasPendingHookDoneCompletion()) {
    recordAgentFinishDropped('pane-pruned-before-quiet-window', { workspaceId, paneKey })
  }
}

/** The hook lane ignores updates for a pane it does not consider live; only a finish matters here. */
export function recordFinishOnPaneNotLive(
  workspaceId: string,
  paneKey: string,
  state: string
): void {
  if (state === 'done') {
    recordAgentFinishDropped('pane-not-live', { workspaceId, paneKey })
  }
}

/** Completion notifications are off for this pane (setting, or waiting for a fresh working state). */
export function recordHookLaneDisabled(workspaceId: string, paneKey: string): void {
  recordAgentFinishDropped('hook-lane-disabled', { workspaceId, paneKey })
}

/** A pane refused a hook turn end or needs-input, with the reason (no agent evidence, not live,
 *  re-arming, or the hook lane's own gate). */
export function recordHookDispatchRefused(
  kind: 'completion' | 'attention',
  reason: string,
  workspaceId: string,
  paneKey: string
): void {
  recordRendererCrashBreadcrumb(AGENT_FINISH_DROPPED_BREADCRUMB, {
    cause: kind === 'completion' ? 'hook-completion-refused' : 'hook-attention-refused',
    reason,
    workspaceId,
    paneKey
  })
}
