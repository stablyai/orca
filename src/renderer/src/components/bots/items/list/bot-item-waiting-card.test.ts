import { describe, expect, it } from 'vitest'
import { englishTranslate } from '#shared/i18n/english-translate'
import { botItemWaitingCard } from './bot-item-waiting-card'

const cardForName = (name: string) =>
  botItemWaitingCard(
    {
      status: 'waiting',
      wait: null,
      links: [{ kind: 'automation', ref: 'auto-1', name, active: true }]
    },
    1_000,
    englishTranslate,
    () => '5 PM'
  )

describe('botItemWaitingCard', () => {
  it('strips a redundant leading wait prefix when falling back to an automation name', () => {
    expect(cardForName('Wait for PR #56828 merge (Item 1186)')).toEqual({
      heading: 'Waiting on PR #56828 merge (Item 1186)',
      note: null
    })
    expect(cardForName('Waiting on review')).toEqual({
      heading: 'Waiting on review',
      note: null
    })
    expect(cardForName('PR #56828')).toEqual({
      heading: 'Waiting on PR #56828',
      note: null
    })
    expect(cardForName('Wait for ')).toEqual({
      heading: 'Waiting on Wait for',
      note: null
    })
  })
})
