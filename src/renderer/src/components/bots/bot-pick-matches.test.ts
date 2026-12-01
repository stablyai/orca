import { expect, it } from 'vitest'
import { parseBotSearchQuery } from '../../../../shared/bots/bot-sidebar-search'
import { indexBotPicks, matchBotPicks } from './bot-pick-matches'

it('ranks name, purpose and source with accents and shows late detail matches', () => {
  const candidates = [
    { name: 'Marsh', source: 'Sage' },
    { name: 'Orchard', detail: 'Prepares season summaries and sends them to the Café Sage' },
    { name: 'Sagebrush', detail: 'Sage garden plans', source: 'Sage' },
    { name: 'Sage Crew' }
  ].map((candidate, index) => ({
    ...candidate,
    item: index,
    key: String(index),
    optionId: String(index)
  }))
  const index = indexBotPicks(candidates)
  const results = matchBotPicks(index, parseBotSearchQuery('SAGE')!)
  expect(results.map((row) => row.name)).toEqual(['Sagebrush', 'Sage Crew', 'Orchard', 'Marsh'])
  expect(results[0]).toMatchObject({
    nameRanges: [{ start: 0, end: 4 }],
    detailRanges: [{ start: 0, end: 4 }],
    sourceRanges: [{ start: 0, end: 4 }]
  })
  const [purpose] = matchBotPicks(index, parseBotSearchQuery('sa cafe')!)
  expect(purpose?.name).toBe('Orchard')
  expect(purpose?.detail?.startsWith('…')).toBe(true)
  expect(purpose?.detailRanges?.map(({ start, end }) => purpose.detail?.slice(start, end))).toEqual(
    ['Café', 'Sa']
  )
})
