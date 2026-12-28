import { expect, it } from 'vitest'
import { reportChecksCreateFailure } from './checks-panel-create-failure'

it('keeps the stack error visible when linking the created review replaces the composer', async () => {
  const result = {
    ok: false,
    createdReview: { number: 42, url: 'https://example.org/42' },
    error: 'Stack unavailable'
  }
  let panelContextKey = 'create'
  const notices: string[] = []
  await reportChecksCreateFailure({
    createdReview: result.createdReview,
    panelShowsReview: panelContextKey === 'create',
    linkReview: async (number) => {
      panelContextKey = `review-${number}`
    },
    showInline: () => {
      if (panelContextKey === 'create') {
        notices.push('inline')
      }
    },
    showToast: () => notices.push(result.error)
  })
  expect(panelContextKey).toBe('review-42')
  expect(notices).toEqual(['Stack unavailable'])
})
