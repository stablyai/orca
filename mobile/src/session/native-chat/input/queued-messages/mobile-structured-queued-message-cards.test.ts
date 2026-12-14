import { headSendableQueuedMessageCard } from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import { queuedMessageCardSendNowAction } from '../../../../../../src/shared/agent-session/view/queued-message-send-now-action'
import { expect, it } from 'vitest'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { translate } from '../../../../i18n/mobile-i18n'
import { mobileQueuedMessageCards } from './mobile-structured-queued-message-cards'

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

it('preserves interrupt semantics when a queued Hermes image is displayed as a caption', () => {
  const draft = message('caption', 1)
  const cards = mobileQueuedMessageCards(
    [
      message('Follow up', 0),
      {
        ...draft,
        body: {
          ...draft.body,
          blocks: [...draft.body.blocks, { type: 'image-ref', path: 'photo.png' }]
        }
      },
      message('/help', 2)
    ],
    [],
    translate,
    { chatAgent: 'hermes', agentWorking: true }
  )
  expect(headSendableQueuedMessageCard(cards.slice(1), false)?.messageId).toBe('caption')
  expect(headSendableQueuedMessageCard(cards.slice(1), true)).toBeNull()
  expect(cards.map((card) => queuedMessageCardSendNowAction(card, true, false))).toEqual([
    'steer',
    'interrupt',
    'interrupt'
  ])
})
