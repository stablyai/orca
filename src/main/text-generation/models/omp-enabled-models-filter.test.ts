import { describe, expect, it } from 'vitest'
import type { CommitMessageModel } from '#shared/source-control/ai/generation/commit-message-agent-spec'
import { filterOmpModelsByEnabledModels } from './omp-enabled-models-filter'

const CATALOG: CommitMessageModel[] = [
  { id: 'anthropic/claude-sonnet-4-5', label: 'Claude Sonnet 4.5', description: 'anthropic' },
  { id: 'anthropic/claude-opus-4-5', label: 'Claude Opus 4.5', description: 'anthropic' },
  { id: 'anthropic/claude-haiku-4-5', label: 'Claude Haiku 4.5', description: 'anthropic' },
  { id: 'openai/gpt-4.1', label: 'GPT-4.1', description: 'openai' },
  { id: 'openai/o3', label: 'o3', description: 'openai' },
  { id: 'openrouter/google/gemini-2.5-pro', label: 'Gemini 2.5 Pro', description: 'openrouter' }
]

describe('filterOmpModelsByEnabledModels brace expansion', () => {
  it('expands brace-only provider/model patterns without requiring *, ?, or [', () => {
    const filtered = filterOmpModelsByEnabledModels(CATALOG, ['anthropic/claude-{sonnet,opus}-4-5'])
    expect(filtered.map((model) => model.id)).toEqual([
      'anthropic/claude-sonnet-4-5',
      'anthropic/claude-opus-4-5'
    ])
  })

  it('expands brace-only bare model id patterns and thinking suffixes', () => {
    const bareFiltered = filterOmpModelsByEnabledModels(CATALOG, ['{gpt-4.1,o3}'])
    expect(bareFiltered.map((model) => model.id)).toEqual(['openai/gpt-4.1', 'openai/o3'])

    const suffixFiltered = filterOmpModelsByEnabledModels(CATALOG, [
      'anthropic/claude-{sonnet,opus}-4-5:high'
    ])
    expect(suffixFiltered.map((model) => model.id)).toEqual([
      'anthropic/claude-sonnet-4-5',
      'anthropic/claude-opus-4-5'
    ])
  })

  it('matches slash-containing model ids when braces expand to multiple provider/* globs', () => {
    const filtered = filterOmpModelsByEnabledModels(CATALOG, ['{openrouter,openai}/*'])
    expect(filtered.map((model) => model.id)).toEqual([
      'openai/gpt-4.1',
      'openai/o3',
      'openrouter/google/gemini-2.5-pro'
    ])
  })

  it('keeps all models when a brace pattern matches nothing', () => {
    const filtered = filterOmpModelsByEnabledModels(CATALOG, [
      'anthropic/claude-{unknown,missing}-4-5'
    ])
    expect(filtered.map((model) => model.id)).toEqual([
      'anthropic/claude-sonnet-4-5',
      'anthropic/claude-opus-4-5',
      'anthropic/claude-haiku-4-5',
      'openai/gpt-4.1',
      'openai/o3',
      'openrouter/google/gemini-2.5-pro'
    ])
  })
})
