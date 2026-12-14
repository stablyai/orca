import { describe, expect, it } from 'vitest'
import { discoverModelsWithHostCache } from './model-discovery-host-cache'
import type { DiscoverCommitMessageModelsResult } from '../source-control-text-generation-types'

function probeResult(modelId: string): DiscoverCommitMessageModelsResult {
  const models = [{ id: modelId, label: modelId }]
  return {
    success: true,
    catalogOrigin: 'probe',
    capability: {
      id: 'claude',
      label: 'Claude Code',
      modelSource: 'dynamic',
      defaultModelId: modelId,
      models
    },
    models,
    defaultModelId: modelId
  }
}

describe('discoverModelsWithHostCache for claude', () => {
  it('shares native Claude probes across worktrees while isolating WSL cwd, account dir, and routing env', async () => {
    let run = 0
    const discover = (env: NodeJS.ProcessEnv, options: { cwd?: string; wslDistro?: string } = {}) =>
      discoverModelsWithHostCache(
        { agentId: 'claude', agentCommandOverride: undefined, env, options },
        async () => probeResult(`provider-${++run}/claude-sonnet-5-5`)
      )
    const idOf = (res: DiscoverCommitMessageModelsResult) =>
      res.success ? res.models[0]?.id : null

    const baseEnv = {
      CLAUDE_CONFIG_DIR: '/tmp/claude-a',
      ANTHROPIC_BASE_URL: 'https://gateway-a.example'
    }
    const first = await discover(baseEnv, { cwd: '/repo-0' })
    expect(idOf(first)).toBe('provider-1/claude-sonnet-5-5')

    // Native probes run with useCwdForNative: false, so 40 distinct native worktrees share one cache entry.
    for (let i = 1; i < 40; i += 1) {
      expect(await discover(baseEnv, { cwd: `/repo-${i}` })).toEqual(first)
    }

    // WSL probes honor cwd and distro, so distinct WSL folders probe separately.
    expect(idOf(await discover(baseEnv, { cwd: '/home/u/a', wslDistro: 'Ubuntu' }))).toBe(
      'provider-2/claude-sonnet-5-5'
    )
    expect(idOf(await discover(baseEnv, { cwd: '/home/u/b', wslDistro: 'Ubuntu' }))).toBe(
      'provider-3/claude-sonnet-5-5'
    )

    // Different CLAUDE_CONFIG_DIR probes separately.
    expect(
      idOf(await discover({ ...baseEnv, CLAUDE_CONFIG_DIR: '/tmp/claude-b' }, { cwd: '/repo-0' }))
    ).toBe('provider-4/claude-sonnet-5-5')

    // Different gateway URL probes separately, while rotating AWS_SESSION_TOKEN does not bust cache.
    const gwB = await discover(
      { ...baseEnv, ANTHROPIC_BASE_URL: 'https://gateway-b.example', AWS_SESSION_TOKEN: 't1' },
      { cwd: '/repo-0' }
    )
    expect(idOf(gwB)).toBe('provider-5/claude-sonnet-5-5')
    expect(
      await discover(
        { ...baseEnv, ANTHROPIC_BASE_URL: 'https://gateway-b.example', AWS_SESSION_TOKEN: 't2' },
        { cwd: '/repo-0' }
      )
    ).toEqual(gwB)
  })
})
