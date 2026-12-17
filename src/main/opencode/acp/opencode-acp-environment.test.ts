import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => '/user-data' })
}))

import { scrubOpenCodeAcpEnvironment } from './opencode-acp-environment'

describe('scrubOpenCodeAcpEnvironment', () => {
  it('keeps managed-account restore markers for shell.create.before', () => {
    const original = JSON.stringify({
      XDG_DATA_HOME: '/host/share',
      XDG_STATE_HOME: null,
      OPENCODE_AUTH_CONTENT: null,
      OPENCODE_DB: null
    })
    const env: Record<string, string> = {
      XDG_DATA_HOME: '/orca/managed/data',
      XDG_STATE_HOME: '/orca/managed/state',
      ORCA_DATA_ACCOUNT_DATA_HOME: '/orca/managed/data',
      ORCA_DATA_ACCOUNT_STATE_HOME: '/orca/managed/state',
      ORCA_DATA_ACCOUNT_PROVIDER: 'opencode',
      ORCA_DATA_ACCOUNT_ORIGINAL_ENV: original,
      ORCA_OPENCODE_CONFIG_DIR: '/tmp/overlay'
    }

    const removed = scrubOpenCodeAcpEnvironment(env, {})

    expect(env.ORCA_DATA_ACCOUNT_DATA_HOME).toBe('/orca/managed/data')
    expect(env.ORCA_DATA_ACCOUNT_STATE_HOME).toBe('/orca/managed/state')
    expect(env.ORCA_DATA_ACCOUNT_PROVIDER).toBe('opencode')
    expect(env.ORCA_DATA_ACCOUNT_ORIGINAL_ENV).toBe(original)
    expect(env.ORCA_OPENCODE_CONFIG_DIR).toBeUndefined()
    expect(removed).toContain('ORCA_OPENCODE_CONFIG_DIR')
    expect(removed).not.toContain('ORCA_DATA_ACCOUNT_ORIGINAL_ENV')
  })
})
