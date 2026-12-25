import { describe, expect, it } from 'vitest'
import { botToolInputError, type BotToolDetails } from '../../../src/shared/bot-tools'
import type { PhoneMcpServer } from './mcp-server-operations'
import {
  buildRecoveredSecretConfig,
  canSaveRecoveryHeaders,
  recoveryHeaderError
} from './mcp-secret-recovery'

const customHttpServer: PhoneMcpServer = {
  id: 'srv-1',
  name: 'internal-api',
  detail: 'https://mcp.internal.example/v1',
  transport: 'http',
  remote: false,
  signIn: { state: 'lost', unreadable: true },
  agentsOff: [],
  workspaces: { later: true, on: [], off: [] },
  sharedProcess: false
}

const githubServer: PhoneMcpServer = {
  ...customHttpServer,
  id: 'srv-gh',
  name: 'github',
  detail: 'https://api.githubcopilot.com/mcp/'
}

const unreadableGithubDetails: BotToolDetails = {
  version: 'v2',
  server: {
    name: 'github',
    url: 'https://api.githubcopilot.com/mcp/',
    transport: 'http',
    headers: []
  }
}

describe('mcp-secret-recovery', () => {
  it('rejects empty, duplicate (case-insensitive), invalid name, or CR/LF header values', () => {
    expect(canSaveRecoveryHeaders([])).toBe(false)
    expect(canSaveRecoveryHeaders([{ key: 'Authorization', value: '' }])).toBe(false)
    expect(
      canSaveRecoveryHeaders([
        { key: 'Authorization', value: 'Bearer a' },
        { key: 'X-Tenant', value: 'acme' }
      ])
    ).toBe(true)
    expect(
      canSaveRecoveryHeaders([
        { key: 'Authorization', value: 'Bearer a' },
        { key: 'authorization', value: 'Bearer b' }
      ])
    ).toBe(false)

    expect(recoveryHeaderError([{ key: 'Authorization' }], null, 'authorization', 'Bearer b')).toBe(
      'duplicate'
    )
    expect(
      recoveryHeaderError([{ key: 'Authorization' }], 0, 'authorization', 'Bearer b')
    ).toBeNull()
    expect(recoveryHeaderError([], null, 'Bad Header', 'val')).toBe('invalid-name')
    expect(recoveryHeaderError([], null, 'X-Key', 'line1\nline2')).toBe('invalid-value')
  })

  it('rejects whitespace-free tokens that overflow 4096 chars once prefixed, while allowing fitting values', () => {
    const prefix = 'Bearer '
    const exactFitToken = 'a'.repeat(4096 - prefix.length)
    const overflowToken = 'a'.repeat(4096 - prefix.length + 1)
    const alreadyPrefixedFit = `${prefix}${exactFitToken}`
    const alreadyPrefixedOverflow = `${prefix}${overflowToken}`

    expect(recoveryHeaderError([], null, 'Authorization', exactFitToken, prefix)).toBeNull()
    expect(recoveryHeaderError([], null, 'Authorization', overflowToken, prefix)).toBe(
      'invalid-value'
    )
    expect(recoveryHeaderError([], null, 'Authorization', alreadyPrefixedFit, prefix)).toBeNull()
    expect(recoveryHeaderError([], null, 'Authorization', alreadyPrefixedOverflow, prefix)).toBe(
      'invalid-value'
    )

    expect(canSaveRecoveryHeaders([{ key: 'Authorization', value: exactFitToken, prefix }])).toBe(
      true
    )
    expect(canSaveRecoveryHeaders([{ key: 'Authorization', value: overflowToken, prefix }])).toBe(
      false
    )
    expect(
      canSaveRecoveryHeaders([{ key: 'Authorization', value: alreadyPrefixedFit, prefix }])
    ).toBe(true)
    expect(
      canSaveRecoveryHeaders([{ key: 'Authorization', value: alreadyPrefixedOverflow, prefix }])
    ).toBe(false)

    const config = buildRecoveredSecretConfig(githubServer, unreadableGithubDetails, [
      ['Authorization', exactFitToken]
    ])
    expect(botToolInputError(config, 'darwin')).toBeNull()
  })

  it('preserves untouched env vars as keep rows for command servers', () => {
    const commandDetails: BotToolDetails = {
      version: 'v3',
      server: {
        name: 'local-cmd',
        command: 'npx',
        args: ['-y', 'demo-mcp'],
        env: [
          { key: 'API_KEY', configured: true },
          { key: 'ORG_ID', configured: true }
        ]
      }
    }
    const config = buildRecoveredSecretConfig(
      { ...customHttpServer, transport: 'command', name: 'local-cmd', detail: 'npx -y demo-mcp' },
      commandDetails,
      [['API_KEY', 'new-secret']]
    )
    expect(config).toEqual({
      name: 'local-cmd',
      command: 'npx',
      args: ['-y', 'demo-mcp'],
      env: [
        { key: 'ORG_ID', keep: true },
        { key: 'API_KEY', value: 'new-secret' }
      ]
    })
  })
})
