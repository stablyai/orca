import { describe, expect, it, vi } from 'vitest'
import { getStatusPluginManagedXdgSource } from './status-plugin-managed-xdg-source'

type Environment = Record<string, string | undefined>
type ManagedXdgHelpers = {
  restoreManagedDataAccountHostXdgInEnv: (environment: Environment) => void
  applyManagedDataAccountHostXdgShellEnvOverlay: (overlay: Record<string, string>) => void
  registerManagedDataAccountShellXdgHook: (shell: unknown) => Promise<unknown>
}

const MANAGED_DATA = '/topo/managed/opencode/uuid/data'
const MANAGED_STATE = '/topo/managed/opencode/uuid/state'

function loadHelpers(env: Environment = {}, platform = 'linux'): ManagedXdgHelpers {
  const evaluate = new Function(
    'process',
    `${getStatusPluginManagedXdgSource().join('\n')}
return {
  restoreManagedDataAccountHostXdgInEnv,
  applyManagedDataAccountHostXdgShellEnvOverlay,
  registerManagedDataAccountShellXdgHook
};`
  )
  const helpers: ManagedXdgHelpers = evaluate({ env, platform })
  return helpers
}

function managedEnvironment(host: { data: string | null; state: string | null }): Environment {
  return {
    HOME: '/home/user',
    XDG_DATA_HOME: MANAGED_DATA,
    XDG_STATE_HOME: MANAGED_STATE,
    TOPO_DATA_ACCOUNT_DATA_HOME: MANAGED_DATA,
    TOPO_DATA_ACCOUNT_STATE_HOME: MANAGED_STATE,
    TOPO_DATA_ACCOUNT_PROVIDER: 'opencode',
    TOPO_DATA_ACCOUNT_ORIGINAL_ENV: JSON.stringify({
      XDG_DATA_HOME: host.data,
      XDG_STATE_HOME: host.state,
      OPENCODE_AUTH_CONTENT: null,
      OPENCODE_DB: null
    })
  }
}

describe('OpenCode 1.x shell.env overlay', () => {
  it('writes the host XDG roots over the managed ones', () => {
    const base = managedEnvironment({ data: '/host/share', state: '/host/state' })
    const overlay: Record<string, string> = {}

    loadHelpers(base).applyManagedDataAccountHostXdgShellEnvOverlay(overlay)

    expect(overlay).toEqual({ XDG_DATA_HOME: '/host/share', XDG_STATE_HOME: '/host/state' })
  })

  it('writes XDG spec defaults, never undefined, when the host left XDG unset', () => {
    const overlay: Record<string, string> = {}

    loadHelpers(
      managedEnvironment({ data: null, state: null })
    ).applyManagedDataAccountHostXdgShellEnvOverlay(overlay)

    expect(overlay).toEqual({
      XDG_DATA_HOME: '/home/user/.local/share',
      XDG_STATE_HOME: '/home/user/.local/state'
    })
  })

  it('leaves a host-unset key out of the overlay on Windows', () => {
    const base = managedEnvironment({ data: null, state: 'C:\\host\\state' })
    const overlay: Record<string, string> = {}

    loadHelpers(base, 'win32').applyManagedDataAccountHostXdgShellEnvOverlay(overlay)

    expect(overlay).toEqual({ XDG_STATE_HOME: 'C:\\host\\state' })
  })

  it('leaves XDG alone when it is no longer on the managed roots', () => {
    const base = {
      ...managedEnvironment({ data: '/host/share', state: null }),
      XDG_DATA_HOME: '/x'
    }
    const overlay: Record<string, string> = {}

    loadHelpers(base).applyManagedDataAccountHostXdgShellEnvOverlay(overlay)

    expect(overlay).toEqual({})
  })

  it('is a no-op when a second plugin instance runs on the same overlay', () => {
    const helpers = loadHelpers(managedEnvironment({ data: '/host/share', state: null }))
    const overlay: Record<string, string> = {}

    helpers.applyManagedDataAccountHostXdgShellEnvOverlay(overlay)
    helpers.applyManagedDataAccountHostXdgShellEnvOverlay(overlay)

    expect(overlay).toEqual({
      XDG_DATA_HOME: '/host/share',
      XDG_STATE_HOME: '/home/user/.local/state'
    })
  })
})

describe('OpenCode 2 shell create.before', () => {
  it('restores host XDG and removes keys the host left unset', () => {
    const env = managedEnvironment({ data: '/host/share', state: null })

    loadHelpers().restoreManagedDataAccountHostXdgInEnv(env)
    loadHelpers().restoreManagedDataAccountHostXdgInEnv(env)

    expect(env.XDG_DATA_HOME).toBe('/host/share')
    expect('XDG_STATE_HOME' in env).toBe(false)
    expect(env.TOPO_DATA_ACCOUNT_DATA_HOME).toBe(MANAGED_DATA)
  })

  it('registers the restore on the shell create.before hook', async () => {
    const registration = { dispose: vi.fn() }
    const hook = vi.fn(
      async (_name: string, _callback: (event: { env: Environment }) => void) => registration
    )
    const helpers = loadHelpers()

    await expect(helpers.registerManagedDataAccountShellXdgHook({ hook })).resolves.toBe(
      registration
    )
    const [name, callback] = hook.mock.calls[0]
    const env = managedEnvironment({ data: null, state: null })
    callback({ env })

    expect(name).toBe('create.before')
    expect('XDG_DATA_HOME' in env).toBe(false)
    expect('XDG_STATE_HOME' in env).toBe(false)
  })
})
