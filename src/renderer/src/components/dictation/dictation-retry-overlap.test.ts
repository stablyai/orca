import { expect, it } from 'vitest'
import { trimLandedOverlap } from './dictation-retry-overlap'

it('keeps the sign and currency of a number that follows the repeated words', () => {
  const landed = 'Write down the figure.'
  const added = (rest: string) => trimLandedOverlap(landed, `Write down the figure${rest}`).text
  expect(added('.\n$50 for the booking.')).toBe('$50 for the booking.')
  expect(added('. -5 points for the delay.')).toBe('-5 points for the delay.')
  expect(added('. -$5 for the delay.')).toBe('-$5 for the delay.')
  expect(added('. .5 percent.')).toBe('.5 percent.')
})

it('drops punctuation the retry wrote differently after the repeated words', () => {
  const added = (landed: string, retried: string) => trimLandedOverlap(landed, retried).text
  expect(added('He said "hello".', 'He said "hello." Next sentence.')).toBe('Next sentence.')
  expect(added('He said "hello".', 'He said "hello."')).toBe('')
  expect(added('Quel est le prix ?', 'Quel est le prix ! Nouveau texte.')).toBe('Nouveau texte.')
  expect(added('Write down the figure.', 'Write down the figure - then stop.')).toBe('then stop.')
})
