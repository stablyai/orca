import { describe, expect, it } from 'vitest'
import { parseOmpModelList } from '../../../shared/agent-session/options/model-catalog/omp-model-list-probe'
import { filterOmpModelsByEnabledModels } from './omp-enabled-models-filter'

const all = [
  'openai/gpt-5.6-sol',
  'openai/gpt-5.6-sol-mini',
  'openrouter/openai/gpt-4o',
  'openrouter/anthropic/claude-fable-5.1',
  'anthropic/claude-fable-5-1',
  'anthropic/claude-sonnet-5-5',
  'nanogpt/coding-router:max',
  'vertex/claude-opus-4-8@default'
]
const models = parseOmpModelList(
  JSON.stringify({
    models: all.map((selector) => {
      const slash = selector.indexOf('/')
      return { provider: selector.slice(0, slash), id: selector.slice(slash + 1), selector }
    })
  })
)

describe('filterOmpModelsByEnabledModels', () => {
  it.each([
    ['a provider glob, any case', ['ANTHROPIC/CLAUDE-S*'], ['anthropic/claude-sonnet-5-5']],
    [
      'provider/* with slashful ids',
      ['openrouter/*'],
      ['openrouter/openai/gpt-4o', 'openrouter/anthropic/claude-fable-5.1']
    ],
    [
      'a glob with a thinking level, also against bare ids',
      ['openai/*:auto'],
      ['openai/gpt-5.6-sol', 'openai/gpt-5.6-sol-mini', 'openrouter/openai/gpt-4o']
    ],
    ['a glob on a literal :max id', ['nanogpt/*:max'], ['nanogpt/coding-router:max']],
    [
      'braces',
      ['openai/*-{sol,mini}', 'anthropic/*-{fable-*,{sonnet,opus}-*}'],
      [
        'openai/gpt-5.6-sol',
        'openai/gpt-5.6-sol-mini',
        'openrouter/anthropic/claude-fable-5.1',
        'anthropic/claude-fable-5-1',
        'anthropic/claude-sonnet-5-5'
      ]
    ],
    ['an exact id with a thinking level', ['openai/gpt-5.6-sol:high'], ['openai/gpt-5.6-sol']],
    ['a bare id before its longer siblings', ['gpt-5.6-sol'], ['openai/gpt-5.6-sol']],
    ['a fuzzy name', ['sonnet'], ['anthropic/claude-sonnet-5-5']],
    ['blank entries', ['', 'sonnet'], ['anthropic/claude-sonnet-5-5']]
  ])('reads %s', (_name, patterns, expected) => {
    expect(filterOmpModelsByEnabledModels(models, patterns).map(({ id }) => id)).toEqual(expected)
  })

  it.each([
    ['no patterns', []],
    ['a role alias', ['sonnet', '@default']],
    ['a legacy role alias', ['sonnet', 'pi/slow']],
    // OMP runs anthropic/claude-fable-5-1 here, not OpenRouter's copy of the same name.
    ['another spelling of a listed provider id', ['anthropic/claude-fable-5.1']],
    ['braces with too many readings', ['sonnet', `*${'{a,b}'.repeat(17)}`]],
    ['an unclosed brace', ['sonnet', '*{mini,sol']],
    ['an escaped brace', ['sonnet', '*\\{mini,sol}']],
    ['a leading !', ['sonnet', '!openai/*']],
    ['a group', ['sonnet', 'openai/*@(sol|mini)']],
    ['nothing listed', ['openai/*', 'nonexistent']]
  ])('keeps every model for %s', (_name, patterns) => {
    expect(filterOmpModelsByEnabledModels(models, patterns).map(({ id }) => id)).toEqual(all)
  })
})
