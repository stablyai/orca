import { track } from '../../telemetry/client'
import { toAutomaticSwitchTelemetryProvider } from '../../telemetry/automatic-account-switch-telemetry'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

export type LimitContinuationHost = Pick<
  StructuredAgentSessionHost,
  'journalReads' | 'usageLimitContinue'
>

export type LimitFollowKind = 'wait' | 'switch' | 'manual'

export function createLimitFollower(host: LimitContinuationHost, sessionId: string) {
  const turns: string[] = []
  let followed: LimitFollowKind | undefined
  return {
    get lastTurn() {
      return turns.at(-1)
    },
    get followed() {
      return followed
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
      const switching = verdict === 'held' || verdict === 'moved'
      const owed = await host.usageLimitContinue.disposition(sessionId, last)
      const reads = await host.journalReads(sessionId)
      const sent = await reads.turnContinuation(turns)
      const next = sent && sent.clientMessageId !== sentAs ? sent : null
      if (next?.origin === 'client') {
        followed = 'manual'
      } else if (switching || sent?.usageLimitContinuation?.resetFromSwitch) {
        followed ??= 'switch'
      } else if (owed === 'pending' || (sent && followed !== 'manual')) {
        followed = 'wait'
      }
      return next ?? (owed === 'pending' ? 'waiting' : null)
    }
  }
}

export function reportLimitRun(
  agent: string | undefined,
  run: 'chat' | 'bot',
  result: 'completed' | 'failed' | 'not_delivered' | 'timed_out',
  way: LimitFollowKind
) {
  const provider = toAutomaticSwitchTelemetryProvider(agent)
  if (provider) {
    track('automation_limit_run_ended', { provider, run, result, way })
  }
}
