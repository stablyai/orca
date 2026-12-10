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
  // Cross-agent cards offer Interrupt & send while the agent works; only commands wait.
  expect(cards.map((card) => card.waitsForAgent)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined
  ])
})
