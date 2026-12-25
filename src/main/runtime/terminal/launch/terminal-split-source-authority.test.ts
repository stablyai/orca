import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import type * as ShimEnv from './claude-agent-teams-shim-env'

const { ensureShimDir, resolveShimBin } = vi.hoisted(() => ({
  ensureShimDir: vi.fn(async () => '/shim'),
  resolveShimBin: vi.fn<() => string | null>(() => '/bin/orca')
}))

vi.mock('./claude-agent-teams-shim-env', async (importOriginal) => ({
  ...(await importOriginal<typeof ShimEnv>()),
  ensureClaudeAgentTeamsShimDir: ensureShimDir,
  resolveClaudeAgentTeamsShimBin: resolveShimBin
}))

describe('Claude Agent Teams leader auth', () => {
  beforeEach(() => {
    ensureShimDir.mockClear()
    resolveShimBin.mockReset()
    resolveShimBin.mockReturnValue('/bin/orca')
  })

  it('tells the CLI to drop the inherited OAuth token for a saved account', async () => {
    const runtime = new OrcaRuntimeService(null, undefined, {
      prepareClaudeAuth: async () => ({
        configDir: '/homes/b',
        provenance: 'profile:b',
        envPatch: { CLAUDE_CONFIG_DIR: '/homes/b' }
      })
    })

    const launch = await runtime.prepareClaudeAgentTeamsLeaderForHandle({
      handle: 'term-1',
      baseEnv: { CLAUDE_CODE_OAUTH_TOKEN: 'account-a', ANTHROPIC_AUTH_TOKEN: 'gateway' },
      prepareAuth: true
    })

    expect(launch.envToDelete).toEqual(['CLAUDE_CODE_OAUTH_TOKEN'])
    expect(launch.env).toMatchObject({
      CLAUDE_CONFIG_DIR: '/homes/b',
      ORCA_AGENT_TEAMS_SHIM_BIN: '/bin/orca'
    })
    expect(launch.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
    expect(launch).toMatchObject({ teammateMode: 'auto' })
  })

  it('falls back to in-process without tmux shim env when no absolute CLI binary is found', async () => {
    resolveShimBin.mockReturnValue(null)
    const runtime = new OrcaRuntimeService(null, undefined, {
      prepareClaudeAuth: async () => ({
        configDir: '/homes/b',
        provenance: 'profile:b',
        envPatch: { CLAUDE_CONFIG_DIR: '/homes/b' }
      })
    })
    const launch = await runtime.prepareClaudeAgentTeamsLeaderForHandle({
      handle: 'term-1',
      baseEnv: { CLAUDE_CODE_OAUTH_TOKEN: 'account-a', PATH: '/usr/bin' },
      prepareAuth: true
    })

    expect(launch).toEqual({
      env: {
        CLAUDE_CONFIG_DIR: '/homes/b',
        CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1'
      },
      envToDelete: ['CLAUDE_CODE_OAUTH_TOKEN'],
      teammateMode: 'in-process'
    })
    await expect(
      runtime.prepareClaudeAgentTeamsLeaderForHandle({
        handle: 'term-1',
        checkLeader: () => {
          throw new Error('stale_leader')
        },
        baseEnv: { PATH: '/usr/bin' }
      })
    ).rejects.toThrow('stale_leader')
  })
})
