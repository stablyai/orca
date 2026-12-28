import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournal } from '../../../agent-session-journal/store/journal-store'
import { HOST_TEST_NOW } from './structured-agent-session-host-test-data.test-fixture'

type FailedTurn = {
  fence: number
  name: string
  at?: number
  userItemId?: string
  /** The turn's end was never recorded. */
  endUnknown?: boolean
}

/** A finished root turn ended by its account's usage limit, which resets at `resetsAt` (an
 *  unknown reset when null). */
export async function appendUsageLimitedTurn(
  journal: AgentSessionJournal,
  {
    resetsAt,
    name = 'usage-limited',
    ...turn
  }: Omit<FailedTurn, 'name'> & { resetsAt: number | null; name?: string }
): Promise<void> {
  await appendFailedTurn(
    journal,
    { ...turn, name },
    agentSessionFailureFact('usageLimitReached', {
      usageLimit: resetsAt === null ? {} : { resetsAt }
    })
  )
}

/** A finished root turn whose agent failure row records `failure`. */
export async function appendFailedTurn(
  journal: AgentSessionJournal,
  { fence, name, at = HOST_TEST_NOW, userItemId, endUnknown }: FailedTurn,
  failure: AgentSessionFailureFact
): Promise<void> {
  const turn = { provider: 'orca' as const, clientMessageId: name }
  await journal.appendItem(
    turn,
    {
      kind: 'turn',
      turnId: name,
      providerTurnId: name,
      state: 'completed',
      outcome: 'failure',
      startedAt: at,
      ...(endUnknown ? {} : { completedAt: at }),
      ...(userItemId ? { userItemId } : {})
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await journal.appendItem(
    { provider: 'orca', clientMessageId: `${name}-limit` },
    { kind: 'status', ...agentSessionFailureWords(failure, { surface: 'row' }) },
    { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
  )
}
