import { describe, expect, it } from 'vitest'
import { parseOmpModelList } from '../../../shared/agent-session/options/model-catalog/omp-model-list-probe'
import { filterOmpModelsByEnabledModels } from './omp-enabled-models-filter'

const models = parseOmpModelList(
  JSON.stringify({
    models: [
      { provider: 'openai', id: 'gpt-5.6-sol' },
      { provider: 'openrouter', id: 'openai/gpt-4o' },
      { provider: 'anthropic', id: 'claude-sonnet-5-5' },
      { provider: 'qwen', id: 'qwen3-coder' }
    ]
  })
)

function ids(patterns: readonly string[]): string[] {
  return filterOmpModelsByEnabledModels(models, patterns).map((model) => model.id)
}

describe('filterOmpModelsByEnabledModels', () => {
  it('keeps the full list when no patterns are configured', () => {
    expect(ids([])).toEqual(models.map((model) => model.id))
  })

  it('matches provider globs case-insensitively', () => {
    expect(ids(['ANTHROPIC/CLAUDE-*'])).toEqual(['anthropic/claude-sonnet-5-5'])
  })

  it('takes every model of provider/* including slashful ids', () => {
    expect(ids(['openrouter/*'])).toEqual(['openrouter/openai/gpt-4o'])
  })

  it('matches a glob against the bare id as OMP does', () => {
    expect(ids(['openai/*'])).toEqual(['openai/gpt-5.6-sol', 'openrouter/openai/gpt-4o'])
  })

  it('drops unmatched models and ignores blank patterns', () => {
    expect(ids(['', 'qwen/*'])).toEqual(['qwen/qwen3-coder'])
  })
})
