import { expect, it } from 'vitest'
import type { StructuredPromptItem } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import {
  admitBotDockAnswer,
  admitBotDockOpenRequest,
  admitBotDockSnapshot
} from '../../../../shared/bots/bot-dock-snapshot'
import { botDockAsk, botDockAskResponse } from './bot-dock-ask'

const PENDING = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
} as const

function prompt(body: StructuredPromptItem['body'], itemId = 'item-1'): StructuredPromptItem {
  return { itemId, sequence: 1, revision: 1, observedAt: 1000, body }
}

function approval(itemId: string, extra: object = {}): StructuredPromptItem {
  return prompt(
    {
      kind: 'approval',
      title: 'Run shell command',
      detail: 'git status',
      options: [
        { id: 'accept', label: 'Allow' },
        { id: 'decline', label: 'Deny' }
      ],
      resolution: PENDING,
      ...extra
    },
    itemId
  )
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

it('answers in one click only what the dock shows as the chat card would', () => {
  // Plain: the command and its options, all shown.
  expect(botDockAsk('s', approval('a')).oneClick).toBe(true)
  expect(botDockAskResponse(approval('a'), 'accept')).toEqual({
    kind: 'option',
    optionId: 'accept'
  })

  const cardOnly = [
    // Codex file changes: the write-access root and the reason only the card shows.
    approval('b', { description: 'Write access: /repo', decisionReason: 'Edits the config' }),
    // A sign-in page the card opens before it answers.
    approval('c', { subject: { kind: 'url', url: 'https://example.com/login' } }),
    approval('d', { personOnly: true }),
    approval('e', { detail: 'line\n'.repeat(6) }),
    // Two labels that read the same once cut, but answer differently.
    approval('f', {
      options: [
        { id: 'x', label: `${'a'.repeat(120)}X` },
        { id: 'y', label: `${'a'.repeat(120)}Y` }
      ]
    }),
    // ACP allows an empty option id, which the dock's answer contract can't carry.
    approval('g', {
      options: [
        { id: '', label: 'Allow' },
        { id: 'decline', label: 'Deny' }
      ]
    })
  ]
  for (const item of cardOnly) {
    const ask = botDockAsk('s', item)
    expect([ask.oneClick, ask.options]).toEqual([false, []])
    for (const option of item.body.options) {
      expect(botDockAskResponse(item, option.id)).toBeNull()
    }
  }

  const question = (label: string): StructuredPromptItem =>
    prompt({
      kind: 'question',
      question: 'Which one?',
      options: [
        { id: 'q:1', label },
        { id: 'q:2', label: `${label}!` }
      ],
      resolution: PENDING
    })
  expect(botDockAsk('s', question('Short')).oneClick).toBe(true)
  expect(botDockAsk('s', question('a'.repeat(121))).oneClick).toBe(false)
  expect(botDockAskResponse(question('a'.repeat(121)), 'q:1')).toBeNull()
})
