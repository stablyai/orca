import { describe, expect, it } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import {
  canQuickCompleteNeedsYouItem,
  hasUnansweredItemQuestion
} from './bot-item-row-hover-actions'

describe('Needs-you row quick-complete guard', () => {
  it('blocks quick-ticking a Needs-you item with an unanswered --ask question', () => {
    const item = makeTestBotItem(1, {
      status: 'needs_you',
      waitingAsk: 'e12',
      question: {
        eventId: 'e12',
        text: 'Which target should I deploy?',
        decisions: [
          {
            question: 'Which target should I deploy?',
            replies: [
              { label: 'Staging', recommended: true },
              { label: 'Production', recommended: false }
            ]
          }
        ]
      }
    })
    expect(hasUnansweredItemQuestion(item)).toBe(true)
    expect(canQuickCompleteNeedsYouItem(item)).toBe(false)
  })

  it('blocks quick-ticking on a partial answer (question null, host waitingAsk truthy)', () => {
    const item = makeTestBotItem(2, {
      status: 'needs_you',
      question: null,
      waitingAsk: 'e9'
    })
    expect(hasUnansweredItemQuestion(item)).toBe(true)
    expect(canQuickCompleteNeedsYouItem(item)).toBe(false)
  })

  it('allows quick-ticking when host explicitly reports no pending ask (waitingAsk: null) even if question is present', () => {
    const item = makeTestBotItem(3, {
      status: 'needs_you',
      waitingAsk: null,
      question: { eventId: 'e12', text: 'Answered ask still attached' }
    })
    expect(hasUnansweredItemQuestion(item)).toBe(false)
    expect(canQuickCompleteNeedsYouItem(item)).toBe(true)
  })

  it('falls back to item.question when host omits waitingAsk (legacy host)', () => {
    const unansweredLegacy = makeTestBotItem(4, {
      status: 'needs_you',
      waitingAsk: undefined,
      question: { eventId: 'e12', text: 'Legacy ask' }
    })
    expect(hasUnansweredItemQuestion(unansweredLegacy)).toBe(true)
    expect(canQuickCompleteNeedsYouItem(unansweredLegacy)).toBe(false)

    const noQuestionLegacy = makeTestBotItem(5, {
      status: 'needs_you',
      waitingAsk: undefined,
      question: null
    })
    expect(hasUnansweredItemQuestion(noQuestionLegacy)).toBe(false)
    expect(canQuickCompleteNeedsYouItem(noQuestionLegacy)).toBe(true)
  })

  it('allows non-needs_you open items and blocks closed items', () => {
    const working = makeTestBotItem(6, {
      status: 'working',
      waitingAsk: 'e12',
      question: { eventId: 'e12', text: 'Earlier ask' }
    })
    expect(hasUnansweredItemQuestion(working)).toBe(false)
    expect(canQuickCompleteNeedsYouItem(working)).toBe(true)

    for (const status of ['done', 'canceled'] as const) {
      const closed = makeTestBotItem(7, { status, question: null, waitingAsk: null })
      expect(canQuickCompleteNeedsYouItem(closed)).toBe(false)
    }
  })
})
