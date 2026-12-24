import { describe, expect, it } from 'vitest'
import {
  completeFakeSpawn,
  createFakeSpawnedChild
} from '../../../shared/__fixtures__/fake-spawned-child'
import { discoverModelsLocal } from './commit-message-model-discovery'
import type { SpawnSourceControlAgent } from '../source-control-text-generation-types'

const listing = JSON.stringify({
  models: [
    { provider: 'openai', id: 'gpt-5.6-sol' },
    { provider: 'qwen', id: 'qwen3-coder' }
  ]
})
const enabledModels = JSON.stringify({
  key: 'enabledModels',
  value: ['qwen/*'],
  type: 'array',
  description: 'Model scope'
})

function fakeSpawn(config: { stdout?: string; code?: number }): {
  spawnAgent: SpawnSourceControlAgent
  calls: string[][]
} {
  const calls: string[][] = []
  const spawnAgent: SpawnSourceControlAgent = (input) => {
    calls.push(input.args)
    const child = createFakeSpawnedChild()
    setImmediate(() => {
      completeFakeSpawn(child, {
        stdout: input.args.includes('enabledModels') ? (config.stdout ?? '') : listing,
        code: input.args.includes('enabledModels') ? (config.code ?? 0) : 0
      })
    })
    return child
  }
  return { spawnAgent, calls }
}

function discover(spawnAgent: SpawnSourceControlAgent) {
  return discoverModelsLocal({
    agentId: 'omp',
    env: undefined,
    agentCommandOverride: 'omp',
    options: {},
    backslash: 'escape',
    spawnAgent
  })
}

describe('OMP enabledModels discovery filter', () => {
  it('filters the listing by the effective enabledModels patterns', async () => {
    const { spawnAgent, calls } = fakeSpawn({ stdout: enabledModels })
    const result = await discover(spawnAgent)
    expect(calls).toEqual([
      ['models', '--json'],
      ['config', 'get', 'enabledModels', '--json']
    ])
    expect(result.success && result.models.map((model) => model.id)).toEqual(['qwen/qwen3-coder'])
  })

  it('keeps the full listing when the config probe fails', async () => {
    const { spawnAgent } = fakeSpawn({ code: 1 })
    const result = await discover(spawnAgent)
    expect(result.success && result.models.map((model) => model.id)).toEqual([
      'openai/gpt-5.6-sol',
      'qwen/qwen3-coder'
    ])
  })

  it('keeps the full listing when enabledModels is not configured', async () => {
    const { spawnAgent } = fakeSpawn({
      stdout: JSON.stringify({ key: 'enabledModels', value: [], type: 'array' })
    })
    const result = await discover(spawnAgent)
    expect(result.success && result.models.map((model) => model.id)).toEqual([
      'openai/gpt-5.6-sol',
      'qwen/qwen3-coder'
    ])
  })
})
