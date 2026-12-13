import { expect, it } from 'vitest'
import type { StructuredPromptItem } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import {
  admitBotDockAnswer,
  admitBotDockOpenRequest,
  admitBotDockSnapshot
} from '../../../../shared/bots/bot-dock-snapshot'
import { botDockAsk } from './bot-dock-ask'

function approval(itemId: string): StructuredPromptItem {
  return {
    itemId,
    sequence: 1,
    revision: 1,
    observedAt: 1000,
    body: {
      kind: 'approval',
      title: 'Run shell command',
      detail: null,
      options: [{ id: 'allow', label: 'Allow' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

it('keeps an ask whose Codex item id carries a long encoded question id, and tells two apart', () => {
  // A 40-character Chinese question id, encoded into the prompt key and again into the journal key.
  const question = encodeURIComponent('选'.repeat(40))
  const itemId = `orca:${encodeURIComponent(`codex-prompt:thread-1:prompt-1:${question}`)}`
  const ask = botDockAsk('session-1', approval(itemId))
  const bot = {
    hostId: 'local',
    id: 'b',
    name: 'B',
    avatar: null,
    signal: 'attention',
    paused: false
  }
  expect(admitBotDockSnapshot({ bots: [{ ...bot, ask }] })?.bots[0]?.ask?.id).toBe(ask.id)
  expect(
    admitBotDockAnswer({ hostId: 'local', id: 'b', askId: ask.id, optionId: 'allow' })
  ).not.toBeNull()
  expect(admitBotDockOpenRequest({ hostId: 'local', id: 'b', askId: ask.id })).not.toBeNull()

  const longer = botDockAsk('session-1', approval(`${itemId}x`.repeat(4)))
  const other = botDockAsk('session-1', approval(`${itemId}y`.repeat(4)))
  expect(admitBotDockSnapshot({ bots: [{ ...bot, ask: longer }] })?.bots[0]?.ask).not.toBeNull()
  expect(longer.id).not.toBe(other.id)
})
