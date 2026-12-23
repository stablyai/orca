/** A WSL pane's guest wrappers print the ready marker only when the host asks for it (#62268). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPtyShellLaunchPlan } from './shell-launch-plan'
import { createDaemonPtyEnvironment } from './spawn-environment'
import type { PtySubprocessOptions } from './pty-subprocess'

describe('WSL ready-marker request in the daemon launch plan', () => {
  beforeEach(() => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.stubEnv('WSLENV', '')
    vi.stubEnv('ORCA_SHELL_FEATURES', undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  function launch(opts: Partial<PtySubprocessOptions>): {
    shellPath: string
    env: Record<string, string>
  } {
    const spawn: PtySubprocessOptions = { sessionId: 'pane', cols: 80, rows: 24, ...opts }
    const env = createDaemonPtyEnvironment(spawn)
    const plan = createPtyShellLaunchPlan(spawn, env)
    return { shellPath: plan.shellPath, env }
  }

  const wslenvEntries = (env: Record<string, string>): string[] =>
    (env.WSLENV ?? '').split(':').filter(Boolean)

  it('asks the guest for the marker when a WSL pane has a startup command', () => {
    const { shellPath, env } = launch({
      cwd: '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo',
      command: 'claude'
    })
    expect(shellPath).toBe('wsl.exe')
    expect(env.ORCA_SHELL_FEATURES).toBe('ready')
    expect(wslenvEntries(env)).toContain('ORCA_SHELL_FEATURES/u')
  })

  it('leaves a plain WSL pane without the request, even if one was inherited', () => {
    const { shellPath, env } = launch({
      cwd: '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo',
      env: { ORCA_SHELL_FEATURES: 'ready' }
    })
    expect(shellPath).toBe('wsl.exe')
    expect(env.ORCA_SHELL_FEATURES).toBeUndefined()
    expect(wslenvEntries(env).some((entry) => entry.startsWith('ORCA_SHELL_FEATURES'))).toBe(false)
  })

  it.each(['cmd.exe', 'pwsh.exe', 'C:\\Program Files\\Git\\bin\\bash.exe'])(
    'never adds the request for a %s pane',
    (shellOverride) => {
      const { shellPath, env } = launch({ cwd: 'C:\\work', shellOverride, command: 'claude' })
      expect(shellPath.toLowerCase()).not.toContain('wsl')
      expect(env.ORCA_SHELL_FEATURES).toBeUndefined()
      expect(wslenvEntries(env).some((entry) => entry.startsWith('ORCA_SHELL_FEATURES'))).toBe(
        false
      )
    }
  )
})
