import { afterEach, describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { diagnoseGhAuth, parseAuthStatus } from './auth-diagnose'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.mocked(ghExecFileAsync).mockReset()
})

describe('parseAuthStatus', () => {
  it.each([
    [
      'gh 2.40+',
      [
        'ghe.example.com',
        '  ✓ Logged in to ghe.example.com account alice (keyring)',
        '  - Active account: true',
        "  - Token scopes: 'project', 'read:org', 'repo'"
      ],
      [
        {
          host: 'ghe.example.com',
          user: 'alice',
          active: true,
          envToken: null,
          source: 'keyring',
          scopes: ['project', 'read:org', 'repo']
        }
      ]
    ],
    [
      'gh before 2.40',
      [
        'ghe.example.com',
        '  ✓ Logged in to ghe.example.com as alice (GH_ENTERPRISE_TOKEN)',
        '  ✓ Git operations for ghe.example.com configured to use https protocol.',
        '  ✓ Token scopes: project, read:org, repo'
      ],
      [
        {
          host: 'ghe.example.com',
          user: 'alice',
          active: false,
          envToken: 'GH_ENTERPRISE_TOKEN',
          source: 'env',
          scopes: ['project', 'read:org', 'repo']
        }
      ]
    ],
    [
      'a failed login',
      [
        'github.com',
        '  X Failed to log in to github.com account alice (keyring)',
        '  - Active account: true'
      ],
      []
    ]
  ])('reads accounts from %s output', (_label, lines, expected) => {
    expect(parseAuthStatus(lines.join('\n'))).toEqual(expected)
  })

  it.each([
    [
      'a later inactive failed login on the same host',
      [
        'github.com',
        '  ✓ Logged in to github.com account alice (keyring)',
        '  - Active account: true',
        '  X Failed to log in to github.com account bob (keyring)',
        '  - Active account: false'
      ],
      'github.com',
      'alice',
      true
    ],
    [
      'a later active failed login on the same host',
      [
        'github.com',
        '  ✓ Logged in to github.com account alice (keyring)',
        '  - Active account: false',
        '  X Failed to log in to github.com using token (GH_TOKEN)',
        '  - Active account: true'
      ],
      'github.com',
      'alice',
      false
    ],
    [
      'a later timed-out login on the same host',
      [
        'github.com',
        '  ✓ Logged in to github.com account alice (keyring)',
        '  - Active account: true',
        '  X Timeout trying to log in to github.com account bob (keyring)',
        '  - Active account: false'
      ],
      'github.com',
      'alice',
      true
    ],
    [
      'metadata under a later host header',
      [
        'ghe.corp',
        '  ✓ Logged in to ghe.corp account bob (keyring)',
        '  - Active account: true',
        'github.com',
        '  - Active account: false'
      ],
      'ghe.corp',
      'bob',
      true
    ]
  ])('does not mutate an earlier account from %s', (_label, lines, host, user, active) => {
    expect(parseAuthStatus(lines.join('\n'))).toEqual([
      { host, user, active, envToken: null, source: 'keyring', scopes: [] }
    ])
  })
})

describe('diagnoseGhAuth', () => {
  it('leaves activeAccount null and reports keyring fallback when the active GH_TOKEN fails', async () => {
    vi.stubEnv('GH_TOKEN', 'ghp_invalid')
    vi.stubEnv('GITHUB_TOKEN', '')
    vi.stubEnv('GH_HOST', '')
    const stdout = [
      'github.com',
      '  X Failed to log in to github.com using token (GH_TOKEN)',
      '  - Active account: true',
      '  - The token in GH_TOKEN is invalid.',
      '',
      '  ✓ Logged in to github.com account alice (keyring)',
      '  - Active account: false',
      "  - Token scopes: 'project', 'read:org', 'repo'"
    ].join('\n')
    vi.mocked(ghExecFileAsync).mockRejectedValueOnce(
      Object.assign(new Error('gh auth status failed'), { stdout, stderr: '' })
    )

    const diag = await diagnoseGhAuth('github.com')

    expect(diag.activeAccount).toBeNull()
    expect(diag.envTokenInProcess).toBe('GH_TOKEN')
    expect(diag.hasKeyringFallback).toBe(true)
    expect(diag.missingScopes).toEqual(['project', 'read:org', 'repo'])
    expect(diag.accounts).toEqual([
      {
        host: 'github.com',
        user: 'alice',
        active: false,
        envToken: null,
        source: 'keyring',
        scopes: ['project', 'read:org', 'repo']
      }
    ])
  })
})
