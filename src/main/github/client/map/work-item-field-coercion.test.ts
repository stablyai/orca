import { expect, it } from 'vitest'
import { latestReviewsFromRest } from './work-item-field-coercion'

const history = (...reviews: [login: string | null, state: string][]): string =>
  reviews.map(([login, state]) => `${JSON.stringify({ user: { login }, state })}\n`).join('')

const standing = (rest: string, requested: string[] = []): string[] =>
  latestReviewsFromRest(rest, {
    author: 'maker[bot]',
    reviewRequests: requested.map((login) => ({ login, name: null, avatarUrl: '' }))
  }).map(({ login, state }) => `${login} ${state}`)

it('never reads a withdrawn approval as standing in the REST review history', () => {
  expect(standing(history(['sam', 'APPROVED'], ['sam', 'CHANGES_REQUESTED']))).toEqual([
    'sam CHANGES_REQUESTED'
  ])
  expect(standing(history(['sam', 'DISMISSED'], ['sam', 'COMMENTED']))).toEqual(['sam DISMISSED'])
  expect(standing(history(['sam', 'APPROVED'], ['kim', 'APPROVED']), ['sam'])).toEqual([
    'kim APPROVED'
  ])
})

it("keeps a verdict through later comments and skips unsent, deleted-account and the author's own reviews", () => {
  expect(
    standing(
      history(
        ['sam', 'COMMENTED'],
        ['sam', 'APPROVED'],
        ['sam', 'COMMENTED'],
        ['kim', 'PENDING'],
        [null, 'APPROVED'],
        ['maker', 'COMMENTED'],
        ['checker[bot]', 'CHANGES_REQUESTED']
      )
    )
  ).toEqual(['sam APPROVED', 'checker CHANGES_REQUESTED'])
  expect(standing('')).toEqual([])
})
