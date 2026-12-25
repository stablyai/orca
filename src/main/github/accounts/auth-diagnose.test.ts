import { describe, expect, it } from 'vitest'
import { parseAuthStatus } from './auth-diagnose'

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
})
