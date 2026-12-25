import { describe, expect, it } from 'vitest'
import { botItemActivity } from '../../../../src/shared/bots/items/bot-item-activity'
import { makeTestBotItem } from '../../../../src/shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../src/shared/bots/items/bot-items'
import {
  botItemFoldedAskSummary,
  splitBotItemActivityBeforeLiveAsk
} from './bot-item-activity-fold'

const BOT = { kind: 'bot' as const, botId: 'bot-a', chatId: 'chat-home' }
const OWNER = { kind: 'owner' as const }
const ask = (id: string, at: number, prompts: string[], context?: string): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: BOT,
  at,
  data: {
    text: context ? `${context}\n\n${prompts[0]}` : prompts[0]!,
    ask: {
      ...(context ? { context } : {}),
      questions: prompts.map((prompt) => ({ prompt, options: [{ label: 'Yes' }] }))
    }
  }
})

describe('bot-item-activity-fold', () => {
  it('never folds a waiting ask and separates answered vs replaced ask counts', () => {
    const entries = botItemActivity(makeTestBotItem(1, { status: 'needs_you', waitingAsk: 'e4' }), [
      ask('e1', 10, ['Region?', 'Tier?']),
      ask('e2', 20, ['Deploy staging?'], 'Build green.'),
      { id: 'e3', kind: 'commented', actor: OWNER, at: 25, data: { text: 'Yes', answers: 'e2' } },
      ask('e4', 30, ['Deploy prod?'], 'Staging verified.')
    ])
    const at = (k: string) => {
      const e = entries.find((entry) => entry.key === k)
      if (e?.kind !== 'comment') {
        throw new Error(`Missing ${k}`)
      }
      return e
    }
    expect(botItemFoldedAskSummary(at('e1'), { keepExpanded: false })).toEqual({
      total: 2,
      answeredCount: 0,
      question: 'Region?',
      answer: null,
      ended: 'replaced'
    })
    expect(botItemFoldedAskSummary(at('e2'), { keepExpanded: false })).toMatchObject({
      total: 1,
      answeredCount: 1,
      question: 'Deploy staging?',
      answer: 'Yes'
    })
    expect(botItemFoldedAskSummary(at('e4'), { keepExpanded: false })).toBeNull()
  })

  it('keeps the live ask out of earlier and retains one preceding bot comment only without own context', () => {
    const base: BotItemEvent[] = [
      { id: 'e1', kind: 'made', actor: BOT, at: 1, data: { status: 'working' } },
      { id: 'e2', kind: 'commented', actor: BOT, at: 2, data: { text: 'Old' } },
      { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Context' } }
    ]
    const item = makeTestBotItem(1, { status: 'needs_you', waitingAsk: 'e4' })
    const split = (e4: BotItemEvent) =>
      splitBotItemActivityBeforeLiveAsk(botItemActivity(item, [...base, e4]), 'e4').recent.map(
        (e) => e.key
      )
    expect(split(ask('e4', 4, ['Go?']))).toEqual(['e3', 'e4'])
    expect(split(ask('e4', 4, ['Go?'], 'Own context'))).toEqual(['e4'])
  })
})
