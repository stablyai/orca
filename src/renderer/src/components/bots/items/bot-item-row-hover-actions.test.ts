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

  it('blocks quick-ticking when waitingAsk is present even if question is cleared', () => {
    const item = makeTestBotItem(2, {
      status: 'needs_you',
      question: null,
      waitingAsk: 'e9'
    })
    expect(hasUnansweredItemQuestion(item)).toBe(true)
    expect(canQuickCompleteNeedsYouItem(item)).toBe(false)
  })

  it('allows quick-ticking a Needs-you item with an answered question or no question', () => {
    const noQuestion = makeTestBotItem(3, { status: 'needs_you', question: null })
    const answeredMovedToWorking = makeTestBotItem(4, {
      status: 'working',
      question: { eventId: 'e12', text: 'Earlier ask' }
    })
    const answeredClearedNeedsYou = makeTestBotItem(5, {
      status: 'needs_you',
      question: null,
      waitingAsk: undefined
    })

    for (const item of [noQuestion, answeredMovedToWorking, answeredClearedNeedsYou]) {
      expect(hasUnansweredItemQuestion(item)).toBe(false)
      expect(canQuickCompleteNeedsYouItem(item)).toBe(true)
    }
  })

  it('never marks closed items as quick-completable', () => {
    for (const status of ['done', 'canceled'] as const) {
      const item = makeTestBotItem(6, { status, question: null })
      expect(canQuickCompleteNeedsYouItem(item)).toBe(false)
    }
  })
})
