import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import {
  fallbackEntryKey,
  isCurrentFallbackEntry
} from '#shared/bots/fallback/fallback-agent-entries'
import { runsOnEntry } from './structured-agent-session-usage-limit-fallback-model'
import {
  cancelsCut,
  cutPredatesModelSwitch,
  cutPredatesProviderSwitch,
  isUsageLimitChatOpen,
  usageLimitAsleep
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
    !usageLimitAsleep(host.usageLimitAutoContinue, record) &&
    host.usageLimitAutoContinue?.isSupersededRun?.(record.sessionId, cut.turnEndedAt) !== true &&
    isUsageLimitChatOpen(host.store, record.sessionId) &&
    !cancelsCut(record.usageLimitContinueCancel, cut)
  )
}

/** The entry the chat moves to next, skipping those this cut's host already `refused`. */
export function nextFallbackEntry(
  deps: Pick<UsageLimitContinueDeps, 'host' | 'canSwitchTo'>,
  record: AgentSessionRecord,
  cut: Pick<HostUsageLimitCut, 'model'> = {},
  refused: readonly string[] = []
) {
  const runsOn = runsOnEntry(record)
  return deps.host.usageLimitProviderFallback?.candidates(record).find(
    (entry) =>
      !isCurrentFallbackEntry(entry, runsOn) &&
      // The limited turn can have run another model than the one the chat has saved.
      !(cut.model && isCurrentFallbackEntry(entry, { agent: runsOn.agent, model: cut.model })) &&
      !refused.includes(fallbackEntryKey(entry)) &&
      deps.canSwitchTo?.(record, entry.agent) !== false
  )
}
