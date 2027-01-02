import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSender } from '#shared/agent-session/journal/agent-session-message-source'
import { opensUnwatchedTurn } from './structured-agent-session-unwatched-turn'

const workerMail = (sender: Partial<AgentMessageSender> = {}): AgentJournalMessageItem['from'] => ({
  kind: 'agent',
  senders: [
    {
      party: { address: 'dispatch:d', terminalHandle: null, orcaSessionId: null },
      name: null,
      relation: 'worker',
      ...sender
    }
  ],
  orchestration: { message: 'mail-notice', mailbox: 'm', dispatchId: null, messages: [] }
})
const typedBy = { by: 'host' } as const

// A wrong `true` lets mail cut the turn, which its reader then reports as failed or cancelled.
it.each<{
  opener: string
  body: Partial<AgentJournalMessageItem>
  unattendedCard?: boolean
  unwatched: boolean
}>([
  { opener: 'a typed message', body: { typedBy }, unwatched: true },
  { opener: 'a typed queued message', body: { typedBy }, unattendedCard: false, unwatched: true },
  { opener: "a worker's report", body: { from: workerMail() }, unwatched: true },
  { opener: 'a workspace automation or agent send', body: {}, unwatched: false },
  {
    opener: 'an edited automation card',
    body: { typedBy },
    unattendedCard: true,
    unwatched: false
  },
  { opener: 'an agent CLI send', body: { typedBy: { by: 'agent' } }, unwatched: false },
  { opener: 'a bot automation run', body: { origin: 'automation-run' }, unwatched: false },
  { opener: 'an edited delivery', body: { typedBy, origin: 'connector' }, unwatched: false },
  {
    opener: 'a report a connector thread awaits',
    body: { from: workerMail({ toConversation: true }) },
    unwatched: false
  },
  {
    opener: "another bot's request",
    body: { from: workerMail({ relation: 'none', bot: true }) },
    unwatched: false
  }
])('reads $opener as unwatched: $unwatched', async ({ body, unattendedCard, unwatched }) => {
  const message: AgentJournalMessageItem = { kind: 'message', role: 'user', blocks: [], ...body }
  const card = {
    messageId: 'card',
    position: 1,
    body: message,
    fingerprint: '',
    state: 'dispatched' as const,
    holdReason: null,
    returnedReason: null,
    returnedRejection: null,
    consumedAs: 'send',
    queuedAt: null,
    unattended: unattendedCard
  }
  expect(
    await opensUnwatchedTurn(
      { queuedMessages: { get: async () => card } },
      unattendedCard === undefined ? {} : { queuedMessageId: 'card' },
      message
    )
  ).toBe(unwatched)
})
