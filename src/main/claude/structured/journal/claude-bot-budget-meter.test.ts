import { expect, it } from 'vitest'
import { claudeListedCostCheckpoint } from './claude-bot-budget-meter'
import { claudeBudgetSettingsSupported } from '../startup/claude-budget-source'

it('requires qualified effective settings before treating the SDK route as first party', () => {
  expect(claudeBudgetSettingsSupported(null)).toBe(false)
  expect(claudeBudgetSettingsSupported({})).toBe(false)
  expect(claudeBudgetSettingsSupported({ effective: {} })).toBe(true)
  for (const env of [
    { ANTHROPIC_BASE_URL: 'https://proxy.invalid' },
    { ANTHROPIC_CUSTOM_HEADERS: 'Authorization: custom' },
    { CLAUDE_CODE_USE_BEDROCK: '1' },
    { CLAUDE_CODE_USE_VERTEX: '1' },
    { CLAUDE_CODE_USE_FOUNDRY: '1' }
  ]) {
    expect(claudeBudgetSettingsSupported({ effective: { env } })).toBe(false)
  }
})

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
