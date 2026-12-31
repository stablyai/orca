import { track } from '../../telemetry/client'
import { toAutomaticSwitchTelemetryProvider } from '../../telemetry/automatic-account-switch-telemetry'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

export type LimitContinuationHost = Pick<
  StructuredAgentSessionHost,
  'journalReads' | 'usageLimitContinue'
>

export function createLimitFollower(host: LimitContinuationHost, sessionId: string) {
  const turns: string[] = []
  let metLimit = false
  return {
    get metLimit() {
      return metLimit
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
      const sent = await (await host.journalReads(sessionId)).turnContinuation(turns)
      metLimit ||= !!verdict || !!sent
      return sent && sent.clientMessageId !== sentAs ? sent : owed === 'pending' ? 'waiting' : null
    }
  }
}

export function reportLimitRun(
  agent: string | undefined,
  run: 'chat' | 'bot',
  result: 'completed' | 'failed' | 'not_delivered' | 'cancelled' | 'replaced' | 'timed_out'
) {
  const provider = toAutomaticSwitchTelemetryProvider(agent)
  if (provider) {
    track('automation_limit_run_ended', { provider, run, recovery: 'switch', result })
  }
}
