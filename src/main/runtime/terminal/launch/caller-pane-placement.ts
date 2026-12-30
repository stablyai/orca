import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  agentLaunchedTabTrackerFor,
  resolveAgentLauncherTabPlacementFromState,
  type AgentLaunchedTabTracker
} from '../../session-tabs/layout/agent-launched-tab-placement'
import type { TerminalCreateOptions } from './terminal-create-options'

type CallerPlacementOpts = Pick<
  TerminalCreateOptions,
  'callerPaneKey' | 'callerAgentSessionId' | 'targetGroupId' | 'afterTabId'
>

export type TrackedLaunchedTerminal = {
  reconcile(adoptedStablePane: boolean, finalTabId: string): void
  commit(): void
  abortIfUncommitted(): void
}

const NOOP_TRACKED_TERMINAL: TrackedLaunchedTerminal = {
  reconcile: () => {},
  commit: () => {},
  abortIfUncommitted: () => {}
}

function trackLaunchedTerminal(
  tracker: AgentLaunchedTabTracker | undefined,
  tabId: string,
  launcherTabId: string | undefined
): TrackedLaunchedTerminal {
  if (!tracker || !launcherTabId) {
    return NOOP_TRACKED_TERMINAL
  }
  tracker.record(tabId, launcherTabId)
  let committed = false
  return {
    reconcile: (adoptedStablePane, finalTabId) => {
      if (adoptedStablePane || finalTabId !== tabId) {
        tracker.forget(tabId)
      }
    },
    commit: () => {
      committed = true
    },
    abortIfUncommitted: () => {
      if (!committed) {
        tracker.forget(tabId)
      }
    }
  }
}

/** Resolve placement right after the launching agent's tab when no explicit placement was requested. */
export function resolveCallerTabPlacement<O extends CallerPlacementOpts>(
  session: WorkspaceSessionState | null,
  worktreeId: string,
  opts: O,
  tracker: AgentLaunchedTabTracker = agentLaunchedTabTrackerFor(null),
  fallbackSnapshot?: RuntimeMobileSessionTabsSnapshot
): {
  opts: O & { targetGroupId?: string; afterTabId?: string }
  launcherTabId?: string
  track: (tabId: string) => TrackedLaunchedTerminal
} {
  if (opts.targetGroupId || opts.afterTabId) {
    return { opts, track: () => NOOP_TRACKED_TERMINAL }
  }
  if (!opts.callerPaneKey && !opts.callerAgentSessionId) {
    return { opts, track: () => NOOP_TRACKED_TERMINAL }
  }
  const resolved = resolveAgentLauncherTabPlacementFromState(
    session,
    worktreeId,
    {
      ...(opts.callerPaneKey ? { paneKey: opts.callerPaneKey } : {}),
      ...(opts.callerAgentSessionId ? { agentSessionId: opts.callerAgentSessionId } : {})
    },
    tracker,
    fallbackSnapshot
  )
  if (!resolved) {
    return { opts, track: () => NOOP_TRACKED_TERMINAL }
  }
  return {
    opts: { ...opts, targetGroupId: resolved.groupId, afterTabId: resolved.afterTabId },
    launcherTabId: resolved.launcherTabId,
    track: (tabId) => trackLaunchedTerminal(tracker, tabId, resolved.launcherTabId)
  }
}

/** `opts` targeting the launching caller's group and insertion anchor when no explicit placement is set. */
export function inCallerTabGroup<O extends CallerPlacementOpts>(
  session: WorkspaceSessionState | null,
  worktreeId: string,
  opts: O,
  tracker?: AgentLaunchedTabTracker,
  fallbackSnapshot?: RuntimeMobileSessionTabsSnapshot
): O & { targetGroupId?: string; afterTabId?: string } {
  return resolveCallerTabPlacement(session, worktreeId, opts, tracker, fallbackSnapshot).opts
}
