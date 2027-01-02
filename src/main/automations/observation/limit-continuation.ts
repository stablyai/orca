import { track } from '../../telemetry/client'
import { toAutomaticSwitchTelemetryProvider } from '../../telemetry/automatic-account-switch-telemetry'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type * as Journal from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

export type LimitContinuationHost = Pick<
  StructuredAgentSessionHost,
  'journalReads' | 'usageLimitContinue'
>

export type LimitFollowKind = 'wait' | 'switch'

export function createLimitFollower(host: LimitContinuationHost, sessionId: string) {
  const turns: string[] = []
  let followed: LimitFollowKind | undefined
  let waited: string | undefined
  return {
    get lastTurn() {
      return turns.at(-1)
    },
    /** The run's last turn waited here, so its own push is long past. */
    gaveUp(turn: string | undefined) {
      return waited !== undefined && waited === turn
    },
    get followed() {
      return followed
    },
    after: async (
      failedTurn: string | undefined,
      sentAs: string
    ): Promise<Journal.AgentJournalSubmission | 'waiting' | null> => {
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
      const next = sent?.clientMessageId === sentAs ? null : sent
      if (owed === 'pending' && sent && !next) {
        followed = 'wait'
      } else if (switching || next?.usageLimitContinuation?.resetFromSwitch) {
        followed ??= 'switch'
      } else if (owed === 'pending' || next) {
        followed = 'wait'
      }
      if (next) {
        waited = undefined
      } else if (owed === 'pending') {
        waited = last
      }
      return next ?? (owed === 'pending' ? 'waiting' : null)
    }
  }
}

/** Whether a rewind took this accepted send out of the chat, so no turn will come for it. */
export async function sendTakenBack(
  host: Pick<LimitContinuationHost, 'journalReads'>,
  { sessionId, submissions }: Journal.AgentJournalSnapshot,
  id: string
): Promise<boolean> {
  const sent = submissions.findLast((s) => s.queuedMessageId === id || s.clientMessageId === id)
  const key = sent?.dispatchState === 'accepted' && agentJournalSubmissionKey(sent.clientMessageId)
  if (!key) {
    return false
  }
  // A failed lookup proves nothing; the next read of the chat asks again.
  const reads = host.journalReads(sessionId)
  return reads.then((chat) => chat.presentationRemoved(key)).catch(() => false)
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
