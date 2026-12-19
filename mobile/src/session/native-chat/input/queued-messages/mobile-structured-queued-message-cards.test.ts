import { expect, it } from 'vitest'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { createQueueBatchCardSource } from '../../../../../../src/shared/agent-session/view/structured-agent-session-queue-batch'
import { translate } from '../../../../i18n/mobile-i18n'
import {
  mobileQueuedMessageCards,
  mobileWriterRetryBlock
} from './mobile-structured-queued-message-cards'

function message(
  messageId: string,
  position: number,
  targetAgent?: AgentSessionQueuedMessage['targetAgent'],
  extra: Partial<AgentSessionQueuedMessage> = {}
): AgentSessionQueuedMessage {
  return {
    messageId,
    position,
    state: 'waiting',
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: messageId }]
    },
    ...(targetAgent ? { targetAgent } : {}),
    ...extra
  }
}

it('shows the switch destination caption on mobile waiting cards without overriding paused captions', () => {
  const cards = mobileQueuedMessageCards(
    [
      message('m1', 0),
      message('m2', 1, 'codex'),
      message('m3', 2, 'claude'),
      message('m4', 3, 'codex', { paused: true })
    ],
    [],
    translate,
    { chatAgent: 'claude', agentWorking: true }
  )

  expect(cards.map((card) => card.caption)).toEqual([
    null,
    'Switches to Codex',
    'Switches to Claude',
    'Paused'
  ])
  expect(cards.map((card) => card.waitsForAgent)).toEqual([undefined, true, undefined, true])
})

it('keeps host retry restrictions distinct from legacy ID-only cards across the same batch', () => {
  const source = createQueueBatchCardSource()
  const first = message('first', 0, 'codex', { batchRevision: 'same' })
  const returned = message('draft', 1, 'codex', {
    state: 'returned',
    returnedRejection: { kind: 'conversationOpenElsewhere' }
  })
  const read = (changes: Partial<AgentSessionQueuedMessage>) =>
    mobileQueuedMessageCards(source([first, { ...returned, ...changes }]), [], translate)[1]!
  const retryRevision = `v1.${'a'.repeat(64)}`

  expect(mobileWriterRetryBlock(read({}))).toBeUndefined()
  expect(mobileWriterRetryBlock(read({ writerRetryBlocked: 'missingDestination' }))).toBe(
    'missingDestination'
  )
  expect(mobileWriterRetryBlock(read({ writerRetryBlocked: 'destinationUnavailable' }))).toBe(
    'destinationUnavailable'
  )
  expect(
    mobileWriterRetryBlock(read({ retryRevision, writerRetryBlocked: 'destinationUnavailable' }))
  ).toBe('invalid')
  expect(mobileWriterRetryBlock(read({}))).toBeUndefined()
  const versioned = read({ retryRevision })
  expect(versioned.retryRevision).toBe(retryRevision)
  expect(mobileWriterRetryBlock(versioned)).toBeUndefined()
  expect(
    mobileWriterRetryBlock(read({ retryRevision, writerRetryBlocked: 'missingDestination' }))
  ).toBe('invalid')
  expect(mobileWriterRetryBlock(read({ retryRevision: '' }))).toBe('invalid')
})
