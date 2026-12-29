import { expect, it } from 'vitest'
import { trimLandedOverlap } from './dictation-retry-overlap'

it('preserves the amount and sign in the new text after a repeated phrase', () => {
  const landed = 'Write down the figure.'
  expect([
    trimLandedOverlap(landed, 'Write down the figure.\n$50 for the booking.'),
    trimLandedOverlap(landed, 'Write down the figure. -5 points for the delay.')
  ]).toEqual([
    { text: '$50 for the booking.', matched: true },
    { text: '-5 points for the delay.', matched: true }
  ])
})
