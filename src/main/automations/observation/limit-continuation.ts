import { cancelsCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import { track } from '../../telemetry/client'
import { toAutomaticSwitchTelemetryProvider } from '../../telemetry/automatic-account-switch-telemetry'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

export type LimitContinuationHost = Pick<
  StructuredAgentSessionHost,
  'journalReads' | 'usageLimitContinue' | 'deps'
>

export type LimitFailure = 'cancelled' | 'replaced' | 'failed'

export function createLimitFollower(host: LimitContinuationHost, sessionId: string) {
  const turns: string[] = []
  let failure: LimitFailure | undefined
  return {
    get failure() {
      return failure
    },
    after: async (
      failedTurn: string | undefined,
      sentAs: string
    ): Promise<AgentJournalSubmission | 'waiting' | null> => {
      if (failedTurn && !turns.includes(failedTurn)) {
        turns.push(failedTurn)
      }
      const last = turns.at(-1)
      if (!last) {
        return null
      }
      // Before the link: the cut goes once its send is saved.
      const verdict = await host.usageLimitContinue.awaitLimitSwitch(sessionId, last)
      const owed =
        verdict === 'held' || verdict === 'moved'
          ? await host.usageLimitContinue.disposition(sessionId, last)
          : 'ended'
      const reads = await host.journalReads(sessionId)
      const sent = await reads.turnContinuation(turns)
      if (sent || verdict) {
        failure = 'failed'
      }
      if (owed !== 'pending' && (!sent || sent.clientMessageId === sentAs)) {
        const cut = await reads.usageLimitSweepCut()
        if (cut?.turnItemId === last) {
          const { store, usageLimitAutoContinue } = host.deps
          failure = cancelsCut(store.getRecord(sessionId)?.usageLimitContinueCancel, cut)
            ? 'cancelled'
            : usageLimitAutoContinue?.isSupersededRun?.(sessionId, cut.turnEndedAt)
              ? 'replaced'
              : 'failed'
        }
      }
      return sent && sent.clientMessageId !== sentAs ? sent : owed === 'pending' ? 'waiting' : null
    }
  }
}

export function reportLimitRun(
  agent: string | undefined,
  run: 'chat' | 'bot',
  result: 'completed' | LimitFailure | 'not_delivered' | 'timed_out'
) {
  const provider = toAutomaticSwitchTelemetryProvider(agent)
  if (provider) {
    track('automation_limit_run_ended', { provider, run, recovery: 'switch', result })
  }
}
