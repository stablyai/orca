import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../shared/agent-status/contracts/agent-status-freshness'
import type { ParsedAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'
import { isOpenCodeHookRow } from './program-status/hook-precedence'
import { PaneTimers } from './program-status/pane-timers'
import type { EnrichedAgentHookEventPayload } from './server-types'

// Matches terminal-derived OSC 7501 lease cadence so live waiting panes stay well inside the 30-minute TTL.
export const WAITING_HOOK_LEASE_RENEWAL_MS = Math.floor(AGENT_STATUS_STALE_AFTER_MS / 3)

export function isLiveWaitingHookRow(
  row: EnrichedAgentHookEventPayload | AgentHookEventPayload | null | undefined
): row is EnrichedAgentHookEventPayload {
  return (
    row !== null &&
    row !== undefined &&
    'receivedAt' in row &&
    typeof row.receivedAt === 'number' &&
    'stateStartedAt' in row &&
    typeof row.stateStartedAt === 'number' &&
    row.observation?.origin === 'hook' &&
    row.connectionId === null &&
    row.payload.state === 'waiting' &&
    !row.restoredUnconfirmed &&
    !row.providerSessionOnly &&
    row.paneSleep === undefined &&
    !row.structuredHost &&
    row.agentPresence?.ended !== true
  )
}

export function canRenewProgramStatusHookLease(
  previous: EnrichedAgentHookEventPayload | undefined,
  event: { renewsProgramStatusLease?: true; payload: ParsedAgentStatusPayload },
  payload: ParsedAgentStatusPayload,
  lease: {
    connectionId: string | null
    tabId: string | undefined
    worktreeId: string | undefined
    terminalHandle: string | undefined
  }
): previous is EnrichedAgentHookEventPayload {
  return (
    event.renewsProgramStatusLease === true &&
    previous !== undefined &&
    // OpenCode's OSC 7501 reflects all tabs sharing a folder, so it must not renew a tab-local hook row.
    !isOpenCodeHookRow(previous) &&
    !previous.restoredUnconfirmed &&
    !previous.providerSessionOnly &&
    previous.paneSleep === undefined &&
    !previous.structuredHost &&
    previous.agentPresence?.ended !== true &&
    previous.payload.state === payload.state &&
    (!payload.agentType ||
      payload.agentType === 'unknown' ||
      previous.payload.agentType === payload.agentType) &&
    previous.connectionId === lease.connectionId &&
    previous.tabId === lease.tabId &&
    previous.worktreeId === lease.worktreeId &&
    previous.terminalHandle === (lease.terminalHandle ?? previous.terminalHandle)
  )
}

/** Renews live blocking hook rows while their pane still holds a connected PTY and live agent. */
export class WaitingHookLeaseTracker {
  private readonly timers = new PaneTimers()

  sync(
    before: EnrichedAgentHookEventPayload | null | undefined,
    after: EnrichedAgentHookEventPayload | null | undefined,
    onRenew: (paneKey: string) => void
  ): void {
    const afterPaneKey = after?.paneKey
    if (before && before.paneKey !== afterPaneKey) {
      this.timers.cancel(before.paneKey)
    }
    if (!isLiveWaitingHookRow(after)) {
      if (afterPaneKey) {
        this.timers.cancel(afterPaneKey)
      }
      return
    }
    this.timers.deferUnlessPending(after.paneKey, WAITING_HOOK_LEASE_RENEWAL_MS, onRenew)
  }

  clearAll(): void {
    this.timers.clear()
  }
}
