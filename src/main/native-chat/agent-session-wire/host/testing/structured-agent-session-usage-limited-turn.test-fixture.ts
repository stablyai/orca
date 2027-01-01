import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionUsageLimitWindow } from '#shared/agent-session/failures/agent-session-usage-limit'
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
  /** The turn whose background work woke this one. */
  originTurnItemId?: string
  /** The turn's end was never recorded. */
  endUnknown?: boolean
}

/** The root turn a later failure of the same `name` ends. */
export async function appendRunningTurn(
  journal: AgentSessionJournal,
  {
    fence,
    name,
    at = HOST_TEST_NOW,
    userItemId
  }: Omit<FailedTurn, 'endUnknown' | 'originTurnItemId'>
): Promise<void> {
  await journal.appendItem(
    { provider: 'orca', clientMessageId: name },
    {
      kind: 'turn',
      turnId: name,
      providerTurnId: name,
      state: 'running',
      startedAt: at,
      ...(userItemId ? { userItemId } : {})
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

/** A finished root turn ended by its account's usage limit, which resets at `resetsAt` (an
 *  unknown reset when null). */
export async function appendUsageLimitedTurn(
  journal: AgentSessionJournal,
  {
    resetsAt,
    name = 'usage-limited',
    window,
    ...turn
  }: Omit<FailedTurn, 'name'> & {
    resetsAt: number | null
    name?: string
    window?: AgentSessionUsageLimitWindow
  }
): Promise<void> {
  await appendFailedTurn(
    journal,
    { ...turn, name },
    agentSessionFailureFact('usageLimitReached', {
      usageLimit: { ...(window && { window }), ...(resetsAt !== null && { resetsAt }) }
    })
  )
}

/** A finished root turn whose agent failure row records `failure`. One commit, so no reader sees the
 *  turn ended without its cause. */
export async function appendFailedTurn(
  journal: AgentSessionJournal,
  { fence, name, at = HOST_TEST_NOW, userItemId, originTurnItemId, endUnknown }: FailedTurn,
  failure: AgentSessionFailureFact
): Promise<void> {
  const turnItemId = agentJournalItemKey({ provider: 'orca', clientMessageId: name })
  await journal.appendLifecycleBatch({
    settlementId: `${name}-failed`,
    fence,
    mutations: [
      {
        kind: 'item',
        itemId: turnItemId,
        body: {
          kind: 'turn',
          turnId: name,
          providerTurnId: name,
          state: 'completed',
          outcome: 'failure',
          startedAt: at,
          ...(endUnknown ? {} : { completedAt: at }),
          ...(userItemId ? { userItemId } : {}),
          ...(originTurnItemId ? { originTurnItemId } : {})
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      },
      {
        kind: 'item',
        itemId: agentJournalItemKey({ provider: 'orca', clientMessageId: `${name}-limit` }),
        body: { kind: 'status', ...agentSessionFailureWords(failure, { surface: 'row' }) },
        turnScope: { kind: 'turn', turnItemId }
      }
    ]
  })
}
