// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { BotGroupMessage, BotGroupTurn } from '../../../../../shared/bots/bot-group'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { useBotGroupHeldAnswers } from './use-bot-group-held-answers'

type Room = Parameters<typeof useBotGroupHeldAnswers>
type Member = Room[0] extends ReadonlyMap<string, infer Session> ? Session : never

const IDLE: Member = { submissions: [], answerCards: [], isWorking: false }

function post(turn: Partial<BotGroupTurn> = {}): BotGroupMessage {
  return {
    id: 'post',
    groupId: 'group',
    sequence: 1,
    author: { kind: 'owner' },
    text: '@Alma\n\nSQLite',
    createdAt: 1,
    turns: [
      {
        operationId: 'op-alma',
        botId: 'alma',
        botName: 'Alma',
        avatar: null,
        agent: 'codex',
        sessionId: 'alma-chat',
        ...turn
      }
    ]
  }
}

function submission(dispatchState: AgentJournalSubmission['dispatchState']): Member {
  return {
    ...IDLE,
    submissions: [
      {
        clientMessageId: 'op-alma',
        fence: 1,
        payloadFingerprint: 'fingerprint',
        dispatchState,
        providerItemId: null,
        reason: null,
        submittedAt: 1,
        resolvedAt: null
      }
    ]
  }
}

async function answered(stored: BotGroupMessage | null) {
  const view = renderHook(
    ({ alma, messages }: { alma: Member; messages: BotGroupMessage[] }) =>
      useBotGroupHeldAnswers(
        new Map([
          ['alma-chat', alma],
          ['bruno-chat', IDLE]
        ]),
        messages
      ),
    { initialProps: { alma: IDLE, messages: [post()] } }
  )
  await act(() => view.result.current.send('alma-chat', 'which-db', async () => stored))
  return {
    held: () => view.result.current.holds('alma-chat', 'which-db'),
    othersHeld: () =>
      view.result.current.holds('bruno-chat', 'which-db') ||
      view.result.current.holds('alma-chat', 'next-question'),
    show: (alma: Member, message = post()) => view.rerender({ alma, messages: [message] })
  }
}

it('holds a posted answer until its delivery fails, for that member and question only', async () => {
  const answer = await answered(post())
  expect(answer.held()).toBe(true)
  expect(answer.othersHeld()).toBe(false)
  answer.show(submission('accepted'))
  expect(answer.held()).toBe(true)
  answer.show(submission('rejected'))
  expect(answer.held()).toBe(false)
  answer.show(IDLE, post({ error: 'This bot is paused.' }))
  expect(answer.held()).toBe(false)
  answer.show(IDLE, post({ revoked: true }))
  expect(answer.held()).toBe(false)
})

it('gives the answer back when its queued card is withdrawn before the hand-off', async () => {
  const answer = await answered(post())
  answer.show({ ...IDLE, answerCards: [{ messageId: 'op-alma', hold: 'turn' }] })
  expect(answer.held()).toBe(true)
  answer.show(IDLE)
  expect(answer.held()).toBe(false)
})

it('gives the answer back when the room never stored the post', async () => {
  expect((await answered(null)).held()).toBe(false)
})
