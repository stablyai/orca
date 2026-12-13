import { describe, expect, it } from 'vitest'
import { discoverModelsWithHostCache } from './model-discovery-host-cache'
import type { DiscoverCommitMessageModelsResult } from '../source-control-text-generation-types'

function probeResult(modelId: string): DiscoverCommitMessageModelsResult {
  return {
    success: true,
    catalogOrigin: 'probe',
    capability: {
      id: 'claude',
      label: 'Claude Code',
      modelSource: 'dynamic',
      defaultModelId: modelId,
      models: [{ id: modelId, label: modelId }]
    },
    models: [{ id: modelId, label: modelId }],
    defaultModelId: modelId
  }
}

describe('discoverModelsWithHostCache for claude', () => {
  it('shares native Claude probes across worktrees while isolating WSL cwd, account dir, and routing env', async () => {
    let run = 0
    const probe = async () => probeResult(`provider-${++run}/claude-sonnet-5-5`)

    const baseEnv = {
      CLAUDE_CONFIG_DIR: '/tmp/claude-a',
      ANTHROPIC_BASE_URL: 'https://gateway-a.example'
    }
    const first = await discoverModelsWithHostCache(
      {
        agentId: 'claude',
        agentCommandOverride: undefined,
        env: baseEnv,
        options: { cwd: '/repo-0' }
      },
      probe
    )
    expect(first.success && first.models[0]?.id).toBe('provider-1/claude-sonnet-5-5')

    // Native probes run with useCwdForNative: false, so 40 distinct native worktrees share one cache entry.
    for (let index = 1; index < 40; index += 1) {
      const reused = await discoverModelsWithHostCache(
        {
          agentId: 'claude',
          agentCommandOverride: undefined,
          env: baseEnv,
          options: { cwd: `/repo-${index}` }
        },
        probe
      )
      expect(reused).toEqual(first)
    }

    // WSL probes honor cwd and distro, so distinct WSL folders probe separately.
    const wslA = await discoverModelsWithHostCache(
      {
        agentId: 'claude',
        agentCommandOverride: undefined,
        env: baseEnv,
        options: { cwd: '/home/user/proj-a', wslDistro: 'Ubuntu' }
      },
      probe
    )
    expect(wslA.success && wslA.models[0]?.id).toBe('provider-2/claude-sonnet-5-5')
    const wslB = await discoverModelsWithHostCache(
      {
        agentId: 'claude',
        agentCommandOverride: undefined,
        env: baseEnv,
        options: { cwd: '/home/user/proj-b', wslDistro: 'Ubuntu' }
      },
      probe
    )
    expect(wslB.success && wslB.models[0]?.id).toBe('provider-3/claude-sonnet-5-5')

    // Different CLAUDE_CONFIG_DIR probes separately.
    const otherAccount = await discoverModelsWithHostCache(
      {
        agentId: 'claude',
        agentCommandOverride: undefined,
        env: { ...baseEnv, CLAUDE_CONFIG_DIR: '/tmp/claude-b' },
        options: { cwd: '/repo-0' }
      },
      probe
    )
    expect(otherAccount.success && otherAccount.models[0]?.id).toBe('provider-4/claude-sonnet-5-5')

    // Different gateway URL probes separately, while rotating AWS_SESSION_TOKEN does not bust cache.
    const otherGateway = await discoverModelsWithHostCache(
      {
        agentId: 'claude',
        agentCommandOverride: undefined,
        env: {
          ...baseEnv,
          ANTHROPIC_BASE_URL: 'https://gateway-b.example',
          AWS_SESSION_TOKEN: 't1'
        },
        options: { cwd: '/repo-0' }
      },
      probe
    )
    expect(otherGateway.success && otherGateway.models[0]?.id).toBe('provider-5/claude-sonnet-5-5')
    const sameGatewayNewToken = await discoverModelsWithHostCache(
      {
        agentId: 'claude',
        agentCommandOverride: undefined,
        env: {
          ...baseEnv,
          ANTHROPIC_BASE_URL: 'https://gateway-b.example',
          AWS_SESSION_TOKEN: 't2'
        },
        options: { cwd: '/repo-0' }
      },
      probe
    )
    expect(sameGatewayNewToken).toEqual(otherGateway)
  })
})
