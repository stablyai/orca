import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import {
  cancelsCut,
  cutPredatesModelSwitch,
  cutPredatesProviderSwitch,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'

/** A confirmed usage limit of this chat's own agent, which no person's pick or cancel stands against. */
export function isMovableCut(
  deps: UsageLimitContinueDeps,
  record: AgentSessionRecord,
  cut: HostUsageLimitCut
): boolean {
  const { host } = deps
  return (
    cut.signedOut === undefined &&
    !cutPredatesProviderSwitch(record, cut) &&
    cut.switchOnly !== true &&
    cut.explicitPick !== true &&
    // No other continue comes for an unresponsive turn, so a new model alone must not stop its move.
    ('unresponsive' in cut || !cutPredatesModelSwitch(record, cut)) &&
    cut.chain < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT &&
    host.ephemeralSession?.(record.sessionId) !== true &&
    record.location.executionHostId === host.store.hostId &&
    host.usageLimitAutoContinue?.isWorkspaceAsleep(record.location.workspaceId) !== true &&
    host.usageLimitAutoContinue?.isSupersededRun?.(record.sessionId, cut.turnEndedAt) !== true &&
    isUsageLimitChatOpen(host.store, record.sessionId) &&
    !cancelsCut(record.usageLimitContinueCancel, cut)
  )
}
