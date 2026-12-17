import { expect, it } from 'vitest'
import type { Suggestion } from '../../../../shared/bots/bot-look-around'
import { dismissalsToSend, settledStillListed, withSuggestionLine } from './bot-up-next-lines'

const suggestion = (id: string): Suggestion => ({ id, title: id, why: id, ask: id, createdAt: 1 })

it('sends only dismissals that were not undone, over the list as first acted on', () => {
  const first = [suggestion('a'), suggestion('b'), suggestion('c')]
  let lines = withSuggestionLine(null, first, 'a', 'dismissed')
  lines = withSuggestionLine(lines, [suggestion('c')], 'b', 'dismissed')
  lines = withSuggestionLine(lines, [], 'c', 'drafted')
  lines = withSuggestionLine(lines, [], 'a', null)

  expect(dismissalsToSend(lines)).toEqual(['b'])
  expect(lines?.list).toBe(first)
  expect(
    withSuggestionLine(withSuggestionLine(null, first, 'a', 'dismissed'), first, 'a', null)
  ).toBe(null)
})

it('keeps only the settled suggestions the host still lists, and the same set when none is released', () => {
  const settled = new Set(['a', 'b'])

  expect(settledStillListed(settled, [suggestion('a'), suggestion('b'), suggestion('c')])).toBe(
    settled
  )
  expect([...settledStillListed(settled, [suggestion('b'), suggestion('c')])]).toEqual(['b'])
  expect(settledStillListed(settled, []).size).toBe(0)
})
