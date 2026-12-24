import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  completeFakeSpawn,
  createFakeSpawnedChild
} from '../../../shared/__fixtures__/fake-spawned-child'
import { getDefaultSourceControlAiSettings } from '../../../shared/source-control/ai/settings/source-control-ai-settings'
import { withDiscoveredModels } from '../../../shared/source-control/ai/settings/source-control-ai-model-selection'
import { discoverCommitMessageModelsLocal } from '../commit-message-text-generation'
import type { SourceControlAgentSpawnInput } from '../source-control-text-generation-types'

const spawnAgent = vi.hoisted(() => vi.fn())
vi.mock('../execution/source-control-agent-launch', () => ({ spawnSourceControlAgent: spawnAgent }))

type Spawned = Pick<SourceControlAgentSpawnInput, 'binary' | 'args' | 'cwd' | 'useCwdForNative'>

const listing = JSON.stringify({
  models: [
    { provider: 'openai', id: 'gpt-5.6-sol' },
    { provider: 'qwen', id: 'qwen3-coder' }
  ]
})
const patterns = (value: string[]) => ({
  stdout: JSON.stringify({ key: 'enabledModels', value, type: 'array' })
})

let spawned: Spawned[] = []

// Each test uses its own command, since the host's listing is cached per command.
function ompAnswers(configByWorkspace: Record<string, { stdout?: string; code?: number }>): void {
  spawnAgent.mockImplementation(({ binary, args, cwd, useCwdForNative }: Spawned) => {
    spawned.push({ binary, args, cwd, useCwdForNative })
    const child = createFakeSpawnedChild()
    queueMicrotask(() =>
      completeFakeSpawn(
        child,
        args.includes('enabledModels') ? configByWorkspace[cwd ?? ''] : { stdout: listing }
      )
    )
    return child
  })
}

async function discover(command: string, cwd?: string) {
  const result = await discoverCommitMessageModelsLocal('omp', {}, command, cwd ? { cwd } : {})
  if (!result.success) {
    throw new Error(result.error)
  }
  return result.models
}

const hiddenIds = (models: Awaited<ReturnType<typeof discover>>) =>
  models.filter((model) => model.hidden).map(({ id }) => id)

describe('OMP models outside a workspace enabledModels', () => {
  beforeEach(() => {
    spawned = []
  })

  it('marks them per workspace on one shared listing that keeps every model', async () => {
    ompAnswers({ '/a': patterns(['qwen/*']), '/b': patterns(['openai/*']), '/c': patterns([]) })
    const command = 'node /opt/omp/cli.js'

    const inA = await discover(command, '/a')
    expect(inA.map(({ id }) => id)).toEqual(['openai/gpt-5.6-sol', 'qwen/qwen3-coder'])
    expect(hiddenIds(inA)).toEqual(['openai/gpt-5.6-sol'])
    expect(hiddenIds(await discover(command, '/b'))).toEqual(['qwen/qwen3-coder'])
    expect(hiddenIds(await discover(command, '/c'))).toEqual([])

    ompAnswers({ '/a': patterns(['openai/*']) })
    expect(hiddenIds(await discover(command, '/a'))).toEqual(['qwen/qwen3-coder'])

    expect(spawned.filter(({ args }) => args.includes('models'))).toHaveLength(1)
    expect(spawned.find(({ args }) => args.includes('enabledModels'))).toEqual({
      binary: 'node',
      args: ['/opt/omp/cli.js', 'config', 'get', 'enabledModels', '--json'],
      cwd: '/a',
      useCwdForNative: true
    })
  })

  it('hides nothing without a workspace or when the config cannot be read', async () => {
    ompAnswers({ '/failed': { code: 1 }, '/unreadable': { stdout: 'not json' } })
    for (const cwd of [undefined, '/failed', '/unreadable']) {
      expect(hiddenIds(await discover('omp-unread', cwd))).toEqual([])
    }
  })

  it('saves the host list without one workspace marks, so a saved pick stays runnable', async () => {
    ompAnswers({ '/a': patterns(['qwen/*']) })
    const saved = withDiscoveredModels(
      getDefaultSourceControlAiSettings(),
      'omp',
      await discover('omp-saved', '/a'),
      'local'
    )
    expect(saved.discoveredModelsByAgent?.omp).toEqual([
      expect.not.objectContaining({ hidden: true }),
      expect.not.objectContaining({ hidden: true })
    ])
  })
})
