import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import {
  completeFakeSpawn,
  createFakeSpawnedChild
} from '../../../shared/__fixtures__/fake-spawned-child'
import { discoverModelsLocal } from './commit-message-model-discovery'
import type { SourceControlAgentSpawnInput } from '../source-control-text-generation-types'

const listing = JSON.stringify({
  models: [
    { provider: 'openai', id: 'gpt-5.6-sol' },
    { provider: 'qwen', id: 'qwen3-coder' }
  ]
})
const everyModel = ['openai/gpt-5.6-sol', 'qwen/qwen3-coder']

async function discover(
  config: { stdout?: string; stderr?: string; code?: number },
  agentCommandOverride = 'omp'
) {
  const spawns: Pick<SourceControlAgentSpawnInput, 'binary' | 'args' | 'cwd'>[] = []
  const result = await discoverModelsLocal({
    agentId: 'omp',
    env: {},
    agentCommandOverride,
    options: { cwd: '/repo' },
    backslash: 'escape',
    spawnAgent: ({ binary, args, cwd, useCwdForNative }) => {
      spawns.push({ binary, args, cwd: useCwdForNative ? cwd : undefined })
      const child = createFakeSpawnedChild()
      queueMicrotask(() =>
        completeFakeSpawn(child, args.includes('enabledModels') ? config : { stdout: listing })
      )
      return child
    }
  })
  return { spawns, ids: result.success && result.models.map(({ id }) => id) }
}

describe('OMP enabledModels discovery filter', () => {
  it('filters the listing, keeping the arguments of a custom command', async () => {
    const { spawns, ids } = await discover(
      { stdout: JSON.stringify({ key: 'enabledModels', value: ['qwen/*'], type: 'array' }) },
      'node /opt/omp/cli.js'
    )
    expect(spawns).toEqual([
      { binary: 'node', args: ['/opt/omp/cli.js', 'models', '--json'], cwd: undefined },
      {
        binary: 'node',
        args: ['/opt/omp/cli.js', 'config', 'get', 'enabledModels', '--json'],
        cwd: homedir()
      }
    ])
    expect(ids).toEqual(['qwen/qwen3-coder'])
  })

  it.each([
    ['the config command fails', { code: 1, stderr: 'unknown command' }],
    ['its answer is unreadable', { stdout: 'not json' }],
    ['no pattern matches', { stdout: JSON.stringify({ value: ['gone/*'] }) }]
  ])('keeps the full listing when %s', async (_name, config) => {
    expect((await discover(config)).ids).toEqual(everyModel)
  })
})
