import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { prepareGenerationTarget } from './first-work-generation-target'

const gate = vi.hoisted(() => ({ stopped: new Set<string>() }))

// The real gate refuses a stopped distro named by the runtime or by a WSL-share cwd.
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslDistroForPath: async (cwd: string, runtimeDistro: string | null) => {
    const pathDistro = cwd.startsWith('\\\\wsl.localhost\\') ? cwd.split('\\')[3] : null
    const distro = [pathDistro, runtimeDistro].find((name) => name && gate.stopped.has(name))
    return distro ? { distro, state: 'stopped' } : null
  }
}))

const originalPlatform = process.platform
const HOST_CONFIG_DIR = 'C:\\Users\\user\\.claude-host'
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
          : HOST_CONFIG_DIR
      return { configDir, envPatch: { CLAUDE_CONFIG_DIR: configDir }, provenance: 'test' }
    })
  }
}

/** The project runtime decides, never the path: see firstWorkGenerationRuntime. */
function deps(projectDistro: string | null, env = resolvers()) {
  return {
    getAgentEnvResolvers: () => env,
    getGenerationRuntime: () =>
      projectDistro ? { kind: 'wsl' as const, distro: projectDistro } : { kind: 'host' as const }
  }
}

describe('prepareGenerationTarget', () => {
  beforeEach(() => {
    // On Windows a path alone would route a WSL-share worktree into WSL; the runtime must win.
    Object.defineProperty(process, 'platform', { value: 'win32' })
    gate.stopped.clear()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  })

  it('runs a Windows-path worktree in WSL when its project uses the WSL runtime', async () => {
    const cwd = 'C:\\src\\repo'
    const prepared = await prepareGenerationTarget(
      { worktreeId: `repo-1::${cwd}`, cwd },
      'claude',
      deps('Ubuntu')
    )

    const target = prepared.kind === 'ready' ? prepared.target : null
    expect(target).toMatchObject({ kind: 'local', cwd, wslDistro: 'Ubuntu' })
    expect(target?.kind === 'local' ? target.env?.CLAUDE_CONFIG_DIR : null).toBe(
      '/home/user/.local/share/orca/claude-profiles/Ubuntu/home'
    )
  })

  it('runs a WSL-path worktree on the host when its project uses the Windows runtime', async () => {
    const prepared = await prepareGenerationTarget(
      { worktreeId: `repo-1::${WSL_CWD}`, cwd: WSL_CWD },
      'claude',
      deps(null)
    )

    const target = prepared.kind === 'ready' ? prepared.target : null
    expect(target).toMatchObject({ kind: 'local', cwd: WSL_CWD })
    expect(target).not.toHaveProperty('wslDistro')
    expect(target?.kind === 'local' ? target.env?.CLAUDE_CONFIG_DIR : null).toBe(HOST_CONFIG_DIR)
  })

  it('does not prepare the WSL account when the distro stopped since the hook fired', async () => {
    gate.stopped.add('Ubuntu')
    const env = resolvers()

    const prepared = await prepareGenerationTarget(
      { worktreeId: `repo-1::${WSL_CWD}`, cwd: WSL_CWD },
      'claude',
      deps('Ubuntu', env)
    )

    expect(prepared).toEqual({ kind: 'wsl-stopped', distro: 'Ubuntu' })
    expect(env.prepareForClaudeLaunch).not.toHaveBeenCalled()
  })

  it('does not open a WSL-share cwd from the host when its distro stopped', async () => {
    gate.stopped.add('Ubuntu')
    const env = resolvers()

    const prepared = await prepareGenerationTarget(
      { worktreeId: `repo-1::${WSL_CWD}`, cwd: WSL_CWD },
      'claude',
      deps(null, env)
    )

    expect(prepared).toEqual({ kind: 'wsl-stopped', distro: 'Ubuntu' })
    expect(env.prepareForClaudeLaunch).not.toHaveBeenCalled()
  })

  it('reports a runtime that needs repair without preparing any account', async () => {
    const env = resolvers()

    const prepared = await prepareGenerationTarget(
      { worktreeId: 'repo-1::C:\\src\\repo', cwd: 'C:\\src\\repo' },
      'claude',
      {
        getAgentEnvResolvers: () => env,
        getGenerationRuntime: () => ({ kind: 'repair-required', error: 'needs repair' })
      }
    )

    expect(prepared).toEqual({ kind: 'runtime-repair', error: 'needs repair' })
    expect(env.prepareForClaudeLaunch).not.toHaveBeenCalled()
  })
})
