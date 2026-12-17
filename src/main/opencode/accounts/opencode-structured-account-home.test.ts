import { describe, expect, it } from 'vitest'
import { environmentForStructuredOpenCodeAccountHome } from './opencode-structured-account-home'

describe('environmentForStructuredOpenCodeAccountHome', () => {
  it('captures host XDG before applying the managed overlay', () => {
    const managed = {
      XDG_DATA_HOME: '/orca/accounts/opencode/uuid/data',
      XDG_STATE_HOME: '/orca/accounts/opencode/uuid/state',
      OPENCODE_DB: 'opencode.db',
      OPENCODE_AUTH_CONTENT: ''
    }
    const env = environmentForStructuredOpenCodeAccountHome(
      { kind: 'opencode', locator: { kind: 'managed', managedProfileId: 'uuid' } },
      {
        baseEnvironment: {
          PATH: '/usr/bin',
          XDG_DATA_HOME: '/host/.local/share',
          XDG_STATE_HOME: '/host/.local/state'
        },
        managedAccounts: {
          restoreOriginalEnvironment: () => undefined,
          environmentForAccount: () => managed
        }
      }
    )

    expect(env.XDG_DATA_HOME).toBe(managed.XDG_DATA_HOME)
    expect(env.ORCA_DATA_ACCOUNT_DATA_HOME).toBe(managed.XDG_DATA_HOME)
    expect(env.ORCA_DATA_ACCOUNT_PROVIDER).toBe('opencode')
    expect(JSON.parse(env.ORCA_DATA_ACCOUNT_ORIGINAL_ENV)).toMatchObject({
      XDG_DATA_HOME: '/host/.local/share',
      XDG_STATE_HOME: '/host/.local/state'
    })
  })
})
