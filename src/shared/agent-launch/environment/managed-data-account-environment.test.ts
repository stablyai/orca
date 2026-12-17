import { describe, expect, it } from 'vitest'
import {
  MANAGED_DATA_ACCOUNT_ORIGINAL_ENV,
  applyManagedDataAccountHostXdgShellEnvOverlay,
  captureManagedDataAccountOriginalEnvironment,
  restoreManagedDataAccountHostXdgInEnv
} from './managed-data-account-environment'

describe('restoreManagedDataAccountHostXdgInEnv', () => {
  it('restores host XDG when the env still carries the managed-account overlay', () => {
    const environment: Record<string, string | undefined> = {
      XDG_DATA_HOME: '/host/.local/share',
      XDG_STATE_HOME: '/host/.local/state'
    }
    captureManagedDataAccountOriginalEnvironment(environment as Record<string, string>)
    const managedData = '/orca/managed-data-accounts/opencode/uuid/data'
    const managedState = '/orca/managed-data-accounts/opencode/uuid/state'
    environment.XDG_DATA_HOME = managedData
    environment.XDG_STATE_HOME = managedState
    environment.ORCA_DATA_ACCOUNT_DATA_HOME = managedData
    environment.ORCA_DATA_ACCOUNT_STATE_HOME = managedState
    environment.ORCA_DATA_ACCOUNT_PROVIDER = 'opencode'

    restoreManagedDataAccountHostXdgInEnv(environment)

    expect(environment.XDG_DATA_HOME).toBe('/host/.local/share')
    expect(environment.XDG_STATE_HOME).toBe('/host/.local/state')
    expect(environment.ORCA_DATA_ACCOUNT_DATA_HOME).toBe(managedData)
    expect(environment[MANAGED_DATA_ACCOUNT_ORIGINAL_ENV]).toBeTypeOf('string')
  })

  it('unsets managed XDG when the host had no XDG roots', () => {
    const environment: Record<string, string | undefined> = {}
    captureManagedDataAccountOriginalEnvironment(environment as Record<string, string>)
    const managedData = '/orca/managed/data'
    const managedState = '/orca/managed/state'
    environment.XDG_DATA_HOME = managedData
    environment.XDG_STATE_HOME = managedState
    environment.ORCA_DATA_ACCOUNT_DATA_HOME = managedData
    environment.ORCA_DATA_ACCOUNT_STATE_HOME = managedState

    restoreManagedDataAccountHostXdgInEnv(environment)

    expect(environment.XDG_DATA_HOME).toBeUndefined()
    expect(environment.XDG_STATE_HOME).toBeUndefined()
  })

  it('leaves XDG alone when it is not the managed overlay', () => {
    const environment: Record<string, string | undefined> = {
      XDG_DATA_HOME: '/already/restored',
      ORCA_DATA_ACCOUNT_DATA_HOME: '/orca/managed/data',
      ORCA_DATA_ACCOUNT_ORIGINAL_ENV: JSON.stringify({
        XDG_DATA_HOME: '/host/share',
        XDG_STATE_HOME: null,
        OPENCODE_AUTH_CONTENT: null,
        OPENCODE_DB: null
      })
    }

    restoreManagedDataAccountHostXdgInEnv(environment)

    expect(environment.XDG_DATA_HOME).toBe('/already/restored')
  })
})

describe('applyManagedDataAccountHostXdgShellEnvOverlay', () => {
  it('reads markers from process env and writes host XDG into the empty v1 overlay', () => {
    const managedData = '/orca/managed/data'
    const managedState = '/orca/managed/state'
    const base = {
      XDG_DATA_HOME: managedData,
      XDG_STATE_HOME: managedState,
      ORCA_DATA_ACCOUNT_DATA_HOME: managedData,
      ORCA_DATA_ACCOUNT_STATE_HOME: managedState,
      ORCA_DATA_ACCOUNT_ORIGINAL_ENV: JSON.stringify({
        XDG_DATA_HOME: '/host/.local/share',
        XDG_STATE_HOME: '/host/.local/state',
        OPENCODE_AUTH_CONTENT: null,
        OPENCODE_DB: null
      })
    }
    const overlay: Record<string, string | undefined> = {}

    applyManagedDataAccountHostXdgShellEnvOverlay(overlay, base)

    expect(overlay.XDG_DATA_HOME).toBe('/host/.local/share')
    expect(overlay.XDG_STATE_HOME).toBe('/host/.local/state')
    const child = { ...base, ...overlay }
    expect(child.XDG_DATA_HOME).toBe('/host/.local/share')
  })

  it('writes undefined so a host-unset XDG key is omitted after the v1 merge', () => {
    const managedData = '/orca/managed/data'
    const base = {
      XDG_DATA_HOME: managedData,
      ORCA_DATA_ACCOUNT_DATA_HOME: managedData,
      ORCA_DATA_ACCOUNT_ORIGINAL_ENV: JSON.stringify({
        XDG_DATA_HOME: null,
        XDG_STATE_HOME: null,
        OPENCODE_AUTH_CONTENT: null,
        OPENCODE_DB: null
      })
    }
    const overlay: Record<string, string | undefined> = {}

    applyManagedDataAccountHostXdgShellEnvOverlay(overlay, base)

    expect(overlay.XDG_DATA_HOME).toBeUndefined()
    expect(Object.hasOwn(overlay, 'XDG_DATA_HOME')).toBe(true)
  })
})
