import { describe, expect, it } from 'vitest'
import {
  isInsights,
  isMembersView
} from '../../resources/plugins/launch/quibo.quibo-factory/src/plugin-reply'

describe('quibo-factory panel replies', () => {
  it.each([null, undefined, 0, 'ok', {}, { error: 'unknown panel' }, { members: null }])(
    'rejects a members reply that is not a members view: %j',
    (reply) => {
      expect(isMembersView(reply)).toBe(false)
    }
  )

  it('accepts an engine members view, even an empty one', () => {
    expect(isMembersView({ organisation: null, members: [], error: null })).toBe(true)
    expect(
      isMembersView({
        organisation: 'Acme',
        members: [{ id: 'm', name: 'A', role: 'owner' }],
        error: null
      })
    ).toBe(true)
  })

  it.each([null, 0, {}, { configured: true, totals: {}, traces: [] }])(
    'rejects an insights reply that is not an insights view: %j',
    (reply) => {
      expect(isInsights(reply)).toBe(false)
    }
  )

  it('accepts an insights view with no OTel data', () => {
    const empty = {
      sample: false,
      configured: true,
      error: null,
      traces: [],
      totals: { totalUsd: 0, requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
      byDay: [],
      byModel: [],
      bySession: []
    }
    expect(isInsights(empty)).toBe(true)
  })
})
