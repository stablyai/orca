import { describe, expect, it } from 'vitest'
import { botItemActivity } from '../../../../src/shared/bots/bot-item-activity'
import { makeTestBotItem } from '../../../../src/shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../src/shared/bots/bot-items'
import {
  botItemFoldedAskSummary,
  resolveMobileActivityFold,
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

  it('under last-reply folds through the last owner comment regardless of liveAsk, keeps final owner reply visible, and unfolds when owner has not replied', () => {
    const withAsk = makeTestBotItem(1, { status: 'needs_you', waitingAsk: 'e5' })
    const withOwner: BotItemEvent[] = [
      { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Old' } },
      { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Owner reply' } },
      { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Unread 1' } },
      { id: 'e4', kind: 'commented', actor: BOT, at: 4, data: { text: 'Unread 2' } },
      ask('e5', 5, ['Proceed?'], 'Own context')
    ]
    const foldedWithAsk = splitBotItemActivityBeforeLiveAsk(
      botItemActivity(withAsk, withOwner),
      'e5',
      'last-reply'
    )
    expect(foldedWithAsk.earlier.map((e) => e.key)).toEqual(['e1', 'e2'])
    expect(foldedWithAsk.recent.map((e) => e.key)).toEqual(['e3', 'e4', 'e5'])

    // Also folds when liveAsk is null (no waiting question).
    const noAskItem = makeTestBotItem(1, { status: 'working', waitingAsk: undefined })
    const foldedNoAsk = splitBotItemActivityBeforeLiveAsk(
      botItemActivity(noAskItem, [
        { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Old' } },
        { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Owner reply' } },
        { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'New update' } }
      ]),
      null,
      'last-reply'
    )
    expect(foldedNoAsk.earlier.map((e) => e.key)).toEqual(['e1', 'e2'])
    expect(foldedNoAsk.recent.map((e) => e.key)).toEqual(['e3'])

    // Keeps the final owner reply visible.
    const ownerLast = splitBotItemActivityBeforeLiveAsk(
      botItemActivity(noAskItem, [
        { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Old' } },
        { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Final reply' } }
      ]),
      null,
      'last-reply'
    )
    expect(ownerLast.earlier.map((e) => e.key)).toEqual(['e1'])
    expect(ownerLast.recent.map((e) => e.key)).toEqual(['e2'])

    const withoutOwner: BotItemEvent[] = [
      { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'First' } },
      { id: 'e2', kind: 'commented', actor: BOT, at: 2, data: { text: 'Second' } },
      ask('e5', 5, ['Proceed?'], 'Own context')
    ]
    const unfolded = splitBotItemActivityBeforeLiveAsk(
      botItemActivity(withAsk, withoutOwner),
      'e5',
      'last-reply'
    )
    expect(unfolded.earlier).toEqual([])
    expect(unfolded.recent.map((e) => e.key)).toEqual(['e1', 'e2', 'e5'])
  })

  it('latches open and avoids forced folding when readerMoved arrives while waiting for readiness or earlier pages', () => {
    const item = makeTestBotItem(1, { status: 'needs_you', waitingAsk: 'e3' })
    const entries = botItemActivity(item, [
      { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Old' } },
      { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Owner reply' } },
      ask('e3', 3, ['Proceed?'], 'Own context')
    ])

    const duringPrefHydration = resolveMobileActivityFold({
      entries,
      liveAsk: 'e3',
      initialScrollPosition: 'last-reply',
      initialScrollPositionReady: false,
      waitingLoading: false,
      readerMoved: true,
      foldVisit: { kind: 'pending' }
    })
    expect(duringPrefHydration.nextFold).toEqual({ kind: 'open', expandBoundaryKey: null })

    const afterHydration = resolveMobileActivityFold({
      entries,
      liveAsk: 'e3',
      initialScrollPosition: 'last-reply',
      initialScrollPositionReady: true,
      waitingLoading: false,
      readerMoved: true,
      foldVisit: duringPrefHydration.nextFold
    })
    expect(afterHydration.nextFold).toEqual({ kind: 'open', expandBoundaryKey: null })

    const duringWaitingLoad = resolveMobileActivityFold({
      entries,
      liveAsk: 'e3',
      initialScrollPosition: 'bottom',
      initialScrollPositionReady: true,
      waitingLoading: true,
      readerMoved: true,
      foldVisit: { kind: 'pending' }
    })
    expect(duringWaitingLoad.nextFold).toEqual({ kind: 'open', expandBoundaryKey: null })
  })
})
