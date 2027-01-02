import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatGoogleStatus } from './google-status-format'

beforeEach(() => {
  vi.stubEnv('ORCA_CLI_COMMAND', 'orca')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('Google status output', () => {
  it('reports an unreadable client file instead of saying none yet', () => {
    const reason =
      'Could not decrypt saved Google credential. Approve Keychain access or reconnect Google.'
    const unreadable = formatGoogleStatus({
      client: null,
      clientUnreadable: reason,
      accounts: [],
      defaultAccount: null,
      bots: []
    })
    expect(unreadable.split('\n')[0]).toBe(
      `Google client: unreadable. ${reason} Import it again with \`orca google client import <file>\`.`
    )
    expect(unreadable).not.toContain('none yet')

    const missing = formatGoogleStatus({
      client: null,
      accounts: [],
      defaultAccount: null,
      bots: []
    })
    expect(missing.split('\n')[0]).toBe(
      'Google client: none yet. Add your team’s Desktop app client with `orca google client import <file>`.'
    )

    const saved = formatGoogleStatus({
      client: {
        clientId: 'team-client.apps.googleusercontent.com',
        projectId: 'team-project',
        source: 'imported',
        savedAt: 1_000
      },
      accounts: [],
      defaultAccount: null,
      bots: []
    })
    expect(saved.split('\n')[0]).toBe(
      'Google client: team-client.apps.googleusercontent.com in project team-project'
    )
  })
})
