import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { prepareGenerationTarget } from './first-work-generation-target'

const gate = vi.hoisted(() => ({ stopped: new Set<string>() }))

vi.mock('../../wsl/discovery/wsl-background-exec-gate', () => ({
  blockedWslDistroForExec: async (distro: string) =>
    gate.stopped.has(distro) ? { distro, state: 'stopped' } : null
}))

const originalPlatform = process.platform
const WSL_CWD = '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo'

function resolvers(): CommitMessageAgentEnvironmentResolvers & {
  prepareForClaudeLaunch: ReturnType<typeof vi.fn>
} {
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

describe('prepareGenerationTarget', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    gate.stopped.clear()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  })

  it('runs a Windows worktree on the host with the host account', async () => {
    const prepared = await prepareGenerationTarget('C:\\repo', 'claude', {
      getAgentEnvResolvers: resolvers
    })

    expect(prepared.kind).toBe('ready')
    const target = prepared.kind === 'ready' ? prepared.target : null
    expect(target).toMatchObject({ kind: 'local', cwd: 'C:\\repo' })
    expect(target).not.toHaveProperty('wslDistro')
    expect(target?.kind === 'local' ? target.env?.CLAUDE_CONFIG_DIR : null).toBe(
      'C:\\Users\\user\\.claude-host'
    )
  })

  it('runs a WSL worktree inside its distro with that distro account', async () => {
    const prepared = await prepareGenerationTarget(WSL_CWD, 'claude', {
      getAgentEnvResolvers: resolvers
    })

    const target = prepared.kind === 'ready' ? prepared.target : null
    expect(target).toMatchObject({ kind: 'local', cwd: WSL_CWD, wslDistro: 'Ubuntu' })
    expect(target?.kind === 'local' ? target.env?.CLAUDE_CONFIG_DIR : null).toBe(
      '/home/user/.local/share/orca/claude-profiles/Ubuntu/home'
    )
  })

  it('does not prepare the WSL account when the distro stopped since the hook fired', async () => {
    gate.stopped.add('Ubuntu')
    const env = resolvers()

    const prepared = await prepareGenerationTarget(WSL_CWD, 'claude', {
      getAgentEnvResolvers: () => env
    })

    expect(prepared).toEqual({ kind: 'wsl-stopped', distro: 'Ubuntu' })
    expect(env.prepareForClaudeLaunch).not.toHaveBeenCalled()
  })
})
