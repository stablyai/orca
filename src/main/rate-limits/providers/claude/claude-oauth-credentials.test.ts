import { expect, it } from 'vitest'
import { parseClaudeOAuthCredentialsJson } from './claude-oauth-credentials'

it('reads the stored access token expiry as epoch ms and ignores a null one', () => {
  const read = (expiresAt: number | null) =>
    parseClaudeOAuthCredentialsJson(
      JSON.stringify({
        claudeAiOauth: { accessToken: 'token', refreshToken: 'refresh', expiresAt }
      }),
      'credentials-file'
    ).accessTokenExpiresAt

  expect([read(1_795_000_000_000), read(null)]).toEqual([1_795_000_000_000, undefined])
})

it('marks cleared subscription records separately from empty credentials', () => {
  const clearedSubscription = parseClaudeOAuthCredentialsJson(
    JSON.stringify({
      claudeAiOauth: {
        accessToken: '',
        refreshToken: '',
        expiresAt: 0,
        subscriptionType: 'max',
        rateLimitTier: 'default_claude_max_20x'
      }
    }),
    'credentials-file'
  )
  const empty = parseClaudeOAuthCredentialsJson(JSON.stringify({}), 'credentials-file')
  expect(clearedSubscription.token).toBeNull()
  expect(clearedSubscription.hasSubscriptionRecord).toBe(true)
  expect(clearedSubscription.planType).toBe('max_20x')
  expect(empty.hasSubscriptionRecord).toBeUndefined()
})

it('keeps only signed-in mcpOAuth server identities and never their secrets', () => {
  const result = parseClaudeOAuthCredentialsJson(
    JSON.stringify({
      mcpOAuth: {
        'home-assistant|abc123': {
          serverName: 'home-assistant',
          serverUrl: 'https://ha.local/api/mcp',
          accessToken: 'secret-access-token',
          refreshToken: 'secret-refresh-token',
          clientId: 'secret-client-id',
          clientSecret: 'secret-client-secret'
        },
        'registered-only|def456': {
          serverName: 'registered-only',
          serverUrl: 'https://registered.example/mcp',
          accessToken: '',
          clientId: 'secret-dcr-client-id'
        },
        'malformed|000': ['secret-array-entry']
      }
    }),
    'credentials-file'
  )

  expect(result.mcpOAuthServers).toEqual([
    { name: 'home-assistant', url: 'https://ha.local/api/mcp' }
  ])
  expect(result.unavailable).toBeUndefined()
  expect(JSON.stringify(result)).not.toMatch(/secret-/)
})
