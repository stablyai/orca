import { describe, expect, it } from 'vitest'
import { botToolInputError, type BotToolDetails } from '../../../src/shared/bot-tools'
import {
  buildRecoveredSecretConfig,
  canSaveRecoveryHeaders,
  initialRecoveryHeaders,
  recoveryHeaderError
} from './mcp-secret-recovery'

const unreadableHttpDetails: BotToolDetails = {
  version: 'v1',
  server: {
    name: 'internal-api',
    url: 'https://mcp.internal.example/v1',
    transport: 'http',
    // Host returns [] for unreadable HTTP credentials because sealed header names cannot be opened.
    headers: []
  }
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
  it('allows recovering multiple HTTP headers when unreadable host details expose no header names', () => {
    expect(initialRecoveryHeaders(unreadableHttpDetails)).toEqual([])

    const entries = [
      ['Authorization', 'Bearer token-123'],
      ['X-Workspace-Id', 'ws-42']
    ] as const
    const config = buildRecoveredSecretConfig(unreadableHttpDetails, entries)
    expect(config).toEqual({
      name: 'internal-api',
      url: 'https://mcp.internal.example/v1',
      transport: 'http',
      headers: [
        { key: 'Authorization', value: 'Bearer token-123' },
        { key: 'X-Workspace-Id', value: 'ws-42' }
      ]
    })
    expect(botToolInputError(config, 'darwin')).toBeNull()
  })

  it('seeds catalog preset headers when unreadable and applies the token prefix only to the preset header', () => {
    const seeded = initialRecoveryHeaders(unreadableGithubDetails)
    expect(seeded.map(({ key, value, prefix }) => ({ key, value, prefix }))).toEqual([
      { key: 'Authorization', value: '', prefix: 'Bearer ' }
    ])

    const config = buildRecoveredSecretConfig(unreadableGithubDetails, [
      ['Authorization', 'ghp_secret'],
      ['X-Custom-Tenant', 'acme']
    ])
    expect(config).toEqual({
      name: 'github',
      url: 'https://api.githubcopilot.com/mcp/',
      transport: 'http',
      headers: [
        { key: 'Authorization', value: 'Bearer ghp_secret' },
        { key: 'X-Custom-Tenant', value: 'acme' }
      ]
    })
  })

  it.each([
    ['iskra', 'https://mcp.internal.example/v1'],
    ['custom', 'https://cloud.iskrabot.ru/other']
  ])(
    'preserves raw authorization when only the name or host matches a preset (%s, %s)',
    (name, url) => {
      const details: BotToolDetails = {
        version: 'v1',
        server: { name, url, transport: 'http', headers: [] }
      }

      const config = buildRecoveredSecretConfig(details, [['Authorization', 'abc']])
      expect(config).toMatchObject({ url, headers: [{ key: 'Authorization', value: 'abc' }] })
      expect(initialRecoveryHeaders(details)).toEqual([])
    }
  )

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

    const config = buildRecoveredSecretConfig(unreadableGithubDetails, [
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
    const config = buildRecoveredSecretConfig(commandDetails, [['API_KEY', 'new-secret']])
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
