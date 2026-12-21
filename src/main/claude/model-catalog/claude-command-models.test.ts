import { expect, it } from 'vitest'
import { advertisesClaudeModelList, parseClaudeCommandModels } from './claude-command-models'
import { readClaudeCatalogObservation } from './claude-model-catalog-observation'

it('does not send a models prompt when help only documents a flag, example or nested command', () => {
  expect(advertisesClaudeModelList('  --model <name>   Show available models')).toBe(false)
  expect(advertisesClaudeModelList('  models status [model]   Show models')).toBe(false)
  expect(advertisesClaudeModelList('  models list   List available models')).toBe(false)
  expect(advertisesClaudeModelList('  models     Show available models\r\n')).toBe(true)
})

it('preserves exact wrapper model ids, including spaces and non-ASCII text, without parsing logs', () => {
  const rows = parseClaudeCommandModels(
    '\u001b[32mAvailable Models:\u001b[0m\r\nauto-示例, Example Model Pro, vendor/v2, auto-示例\r\n'
  )
  expect(rows.map((row) => row.id)).toEqual(['auto-示例', 'Example Model Pro', 'vendor/v2'])
  expect(parseClaudeCommandModels('Available Models:\nFoo, Bar\nwarning: unavailable')).toEqual([])
  expect(parseClaudeCommandModels('Login required')).toEqual([])
})

it('keeps a provider label separate from the id and skips unusable JSON rows', () => {
  const rows = parseClaudeCommandModels(
    '{"data":[{"id":"relay/v2","display_name":"Custom"},{"id":"old","disabled":true},{"id":"--help"},{"id":"line\\nbreak"}]}'
  )
  expect(rows.map(({ id, label }) => [id, label])).toEqual([['relay/v2', 'Custom']])
})

it('accepts initialize-only models without reintroducing rows filtered by list_models', () => {
  const replies = new Map<string, unknown>([
    ['orca-signin-discovery', { models: [{ value: 'relay/v2', displayName: 'Custom' }] }]
  ])
  expect(readClaudeCatalogObservation(replies, {}, 'system').models.map((row) => row.id)).toEqual([
    'relay/v2'
  ])
  replies.set('orca-model-discovery', { models: [{ value: 'other' }] })
  expect(readClaudeCatalogObservation(replies, {}, 'system').models.map((row) => row.id)).toEqual([
    'other'
  ])
})
