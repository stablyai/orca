import { expect, it } from 'vitest'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotGroupTurn } from '#shared/bots/groups/bot-group'
import { botGroupTurnRefusal } from '#shared/bots/groups/bot-group-refused-turn'
import { deriveMobileBotGroupTurnHeader } from './use-mobile-bot-group-turn-rows'

const turn: BotGroupTurn = {
  operationId: 'post',
  botId: 'fern',
  botName: 'Fern',
  avatar: null,
  agent: 'codex',
  sessionId: 'fern-session'
}
const refused: AgentJournalSubmission = {
  clientMessageId: 'post-attempt',
  queuedMessageId: 'post',
  fence: 1,
  payloadFingerprint: 'f'.repeat(64),
  dispatchState: 'rejected',
  providerItemId: null,
  reason: 'Could not start.',
  submittedAt: 1,
  resolvedAt: 2
}

it('says a refused turn did not start, though its message is still held, and a waiting one is queued', () => {
  const label = (state: 'returned' | 'waiting') => {
    const refusal = botGroupTurnRefusal('post', [refused], {
      holds: () => true,
      cards: [{ messageId: 'post', state }]
    })
    return deriveMobileBotGroupTurnHeader({
      turn,
      clock: null,
      queued: true,
      refused: refusal !== null,
      t: (_key, fallback) => fallback
    }).pendingLabel
  }
  expect(label('returned')).toBe('Not started')
  expect(label('waiting')).toBe('Queued')
})
