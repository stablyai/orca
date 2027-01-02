import { expect, it } from 'vitest'
import { latestReviewsFromRest } from './work-item-field-coercion'

// GitHub's REST names one app account two ways, so accounts are told apart by id.
const IDS: Record<string, number> = {
  sam: 1,
  kim: 2,
  'checker[bot]': 3,
  Maker: 4,
  'maker-agent[bot]': 4,
  Helper: 5,
  'helper-reviewer[bot]': 5
}
const account = (login: string | null) => ({ id: login ? IDS[login] : null, login })

const history = (...reviews: [login: string | null, state: string][]): string =>
  reviews.map(([login, state]) => `${JSON.stringify({ user: account(login), state })}\n`).join('')

const standing = (rest: string, requested: string[] = []): string[] =>
  latestReviewsFromRest(rest, {
    user: account('Maker'),
    requested_reviewers: requested.map(account)
  }).map(({ login, state }) => `${login} ${state}`)

it('never reads a withdrawn approval as standing in the REST review history', () => {
  expect(standing(history(['sam', 'APPROVED'], ['sam', 'CHANGES_REQUESTED']))).toEqual([
    'sam CHANGES_REQUESTED'
  ])
  expect(standing(history(['sam', 'DISMISSED'], ['sam', 'COMMENTED']))).toEqual(['sam DISMISSED'])
  expect(
    standing(
      history(['sam', 'APPROVED'], ['helper-reviewer[bot]', 'APPROVED'], ['kim', 'APPROVED']),
      ['sam', 'Helper']
    )
  ).toEqual(['kim APPROVED'])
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
        ['maker-agent[bot]', 'COMMENTED'],
        ['checker[bot]', 'CHANGES_REQUESTED']
      )
    )
  ).toEqual(['sam APPROVED', 'checker CHANGES_REQUESTED'])
  expect(standing('')).toEqual([])
})
