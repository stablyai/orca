import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { resolveGenerationTarget } from './first-work-generation-target'

const originalPlatform = process.platform

function resolvers(): CommitMessageAgentEnvironmentResolvers {
  return {
    resolveBaseEnvironment: async () => ({ PATH: 'C:\\Windows' }),
    prepareForClaudeLaunch: vi.fn(async (target) => {
      const configDir =
        target?.runtime === 'wsl'
          ? `/home/user/.local/share/orca/claude-profiles/${target.wslDistro}/home`
          : 'C:\\Users\\user\\.claude-host'
      return { configDir, envPatch: { CLAUDE_CONFIG_DIR: configDir }, provenance: 'test' }
    })
  }
}

describe('resolveGenerationTarget', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  })

  it('runs a Windows worktree on the host with the host account', async () => {
    const target = await resolveGenerationTarget('C:\\repo', 'claude', {
      getAgentEnvResolvers: resolvers
    })

    expect(target).toMatchObject({ kind: 'local', cwd: 'C:\\repo' })
    expect(target).not.toHaveProperty('wslDistro')
    expect(target?.kind === 'local' ? target.env?.CLAUDE_CONFIG_DIR : null).toBe(
      'C:\\Users\\user\\.claude-host'
    )
  })

  it('runs a WSL worktree inside its distro with that distro account', async () => {
    const cwd = '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo'
    const target = await resolveGenerationTarget(cwd, 'claude', {
      getAgentEnvResolvers: resolvers
    })

    expect(target).toMatchObject({ kind: 'local', cwd, wslDistro: 'Ubuntu' })
    expect(target?.kind === 'local' ? target.env?.CLAUDE_CONFIG_DIR : null).toBe(
      '/home/user/.local/share/orca/claude-profiles/Ubuntu/home'
    )
  })
})
