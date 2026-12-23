import { expect, it } from 'vitest'
import { latestDecisions, reviewDecision } from './review-decision'

const review = (login: string, state: string, minute: number) => ({
  id: `${login}-${minute}`,
  state,
  author: { login },
  submittedAt: `2026-01-01T00:0${minute}:00Z`
})
const decide = (reviews: ReturnType<typeof review>[], reviewDecisionField = '') => {
  const view = { author: { login: 'writer' }, reviews, reviewDecision: reviewDecisionField }
  return reviewDecision(view, latestDecisions(view))
}

it('never calls a pull request approved while a reviewer still asks for changes', () => {
  const asked = review('critic', 'CHANGES_REQUESTED', 1)
  const approved = review('helper', 'APPROVED', 2)
  expect(decide([asked, approved, review('critic', 'COMMENTED', 3)])).toBe('changes')
  expect(decide([asked, approved, review('critic', 'APPROVED', 3)])).toBe('approved')
  expect(decide([review('writer', 'APPROVED', 1)])).toBe('none')
  expect(decide([approved], 'REVIEW_REQUIRED')).toBe('pending')
})
