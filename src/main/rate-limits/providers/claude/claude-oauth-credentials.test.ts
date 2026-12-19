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

it('normalizes future access and refresh expiries in seconds before comparing with epoch ms', () => {
  const credentials = parseClaudeOAuthCredentialsJson(
    JSON.stringify({
      claudeAiOauth: {
        accessToken: 'token',
        expiresAt: 1_800_003_600,
        refreshTokenExpiresAt: '1800007200'
      }
    }),
    'credentials-file'
  )
  expect(credentials.accessTokenExpiresAt).toBe(1_800_003_600_000)
  expect(credentials.refreshTokenExpiresAt).toBe(1_800_007_200_000)
})
