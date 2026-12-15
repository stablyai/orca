import { expect, it } from 'vitest'
import { parseAuthStatus } from './auth-diagnose'

it('reads a GitHub Enterprise Server GH_ENTERPRISE_TOKEN login as an env token', () => {
  // Lines as gh auth status prints them: "  %s Logged in to %s account %s (%s)".
  const status = [
    'ghe.corp.example',
    '  ✓ Logged in to ghe.corp.example account alice (GH_ENTERPRISE_TOKEN)',
    '  - Active account: true',
    '  - Git operations protocol: https',
    '  - Token: gho_************************************',
    "  - Token scopes: 'gist', 'read:org', 'repo'"
  ].join('\n')

  expect(parseAuthStatus(status)).toEqual([
    {
      host: 'ghe.corp.example',
      user: 'alice',
      active: true,
      envToken: 'GH_ENTERPRISE_TOKEN',
      source: 'env',
      scopes: ['gist', 'read:org', 'repo']
    }
  ])
})
