import { expect, it } from 'vitest'
import { claudeListedCostCheckpoint } from './claude-bot-budget-meter'

it('qualifies the full listed SDK checkpoint rather than its partial assistant usage', () => {
  const model = {
    canonicalModel: 'claude-opus-5-5',
    provider: 'firstParty',
    costBasis: 'list',
    costUSD: 0.045744599999999996
  }
  const result = {
    total_cost_usd: 0.045744599999999996,
    usage: { input_tokens: 6, output_tokens: 175 },
    modelUsage: { 'claude-opus-5-5[1m]': model }
  }
  expect(claudeListedCostCheckpoint(result)).toEqual({
    costMicrousd: 45_745,
    model: 'claude-opus-5-5'
  })
  expect(claudeListedCostCheckpoint({ ...result, total_cost_usd: 0.1 }).costMicrousd).toBeNull()
  expect(
    claudeListedCostCheckpoint({
      ...result,
      modelUsage: { model: { ...model, costBasis: 'unknown' } }
    }).costMicrousd
  ).toBeNull()
})
