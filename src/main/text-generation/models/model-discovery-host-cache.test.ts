import { describe, expect, it } from 'vitest'
import { discoverModelsWithHostCache } from './model-discovery-host-cache'
import type { DiscoverCommitMessageModelsResult } from '../source-control-text-generation-types'

const probeResult = (id: string): DiscoverCommitMessageModelsResult => ({
  success: true,
  catalogOrigin: 'probe',
  capability: {
    id: 'claude',
    label: 'Claude Code',
    modelSource: 'dynamic',
    defaultModelId: id,
    models: [{ id, label: id }]
  },
  models: [{ id, label: id }],
  defaultModelId: id
})

describe('discoverModelsWithHostCache for claude', () => {
  it('shares native probes across worktrees while isolating WSL cwd, account dir, and routing env', async () => {
    let run = 0
    const probeId = async (
      env: NodeJS.ProcessEnv,
      options: { cwd?: string; wslDistro?: string } = {}
    ) => {
      const res = await discoverModelsWithHostCache(
        { agentId: 'claude', agentCommandOverride: undefined, env, options },
        async () => probeResult(`p${++run}/claude-sonnet-5-5`)
      )
      return res.success ? res.models[0]?.id : null
    }
    const base = { CLAUDE_CONFIG_DIR: '/tmp/a', ANTHROPIC_BASE_URL: 'https://gw-a.example' }
    const first = await probeId(base, { cwd: '/repo-0' })
    expect(first).toBe('p1/claude-sonnet-5-5')
    for (let i = 1; i < 40; i += 1) {
      expect(await probeId(base, { cwd: `/repo-${i}` })).toBe(first)
    }
    expect(await probeId(base, { cwd: '/u/a', wslDistro: 'Ubuntu' })).toBe('p2/claude-sonnet-5-5')
    expect(await probeId(base, { cwd: '/u/b', wslDistro: 'Ubuntu' })).toBe('p3/claude-sonnet-5-5')
    expect(await probeId({ ...base, CLAUDE_CONFIG_DIR: '/tmp/b' }, { cwd: '/repo-0' })).toBe(
      'p4/claude-sonnet-5-5'
    )
    const gwB = { ...base, ANTHROPIC_BASE_URL: 'https://gw-b.example' }
    expect(await probeId({ ...gwB, AWS_SESSION_TOKEN: 't1' }, { cwd: '/repo-0' })).toBe(
      'p5/claude-sonnet-5-5'
    )
    expect(await probeId({ ...gwB, AWS_SESSION_TOKEN: 't2' }, { cwd: '/repo-0' })).toBe(
      'p5/claude-sonnet-5-5'
    )
  })
})
