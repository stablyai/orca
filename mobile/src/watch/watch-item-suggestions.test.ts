import { expect, it } from 'vitest'
import { resolveWatchItemSuggestion, watchItemSuggestedAsk } from './watch-item-suggestions'

it('sends a structured option to its exact ask and keeps other questions open', () => {
  const item = {
    status: 'needs_you' as const,
    waitingAsk: 'e7',
    question: {
      eventId: 'e7',
      text: 'Ready?',
      decisions: [
        { question: 'Which branch?', replies: [{ label: 'Release', recommended: true }] },
        {
          question: 'Which targets?',
          multi: true as const,
          replies: [{ label: 'Watch', recommended: false }]
        }
      ]
    }
  }
  expect(watchItemSuggestedAsk(item)).toEqual({
    id: 'e7',
    groups: [
      { question: 'Which branch?', options: [{ id: '0:0', label: 'Release', recommended: true }] },
      { question: 'Which targets?', options: [{ id: '1:0', label: 'Watch' }] }
    ]
  })
  expect(resolveWatchItemSuggestion(item, [], { askId: 'e7', optionId: '0:0' })).toBe(
    'Which branch? → Release'
  )
  expect(resolveWatchItemSuggestion(item, [], { askId: 'e6', optionId: '0:0' })).toBeNull()
  expect(
    resolveWatchItemSuggestion({ ...item, status: 'working' }, [], { askId: 'e7', optionId: '0:0' })
  ).toBeNull()
})
