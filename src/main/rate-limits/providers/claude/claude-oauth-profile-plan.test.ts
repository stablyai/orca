import { beforeEach, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn())
vi.mock('./claude-oauth-usage-request', () => ({ requestClaudeOAuthEndpoint: request }))

import {
  clearClaudeProfilePlanCacheForTest,
  fetchClaudeProfilePlanType
} from './claude-oauth-profile-plan'

const profile = (organization_type: string, rate_limit_tier: string) =>
  new Response(JSON.stringify({ organization: { organization_type, rate_limit_tier } }))

beforeEach(() => {
  request.mockReset()
  clearClaudeProfilePlanCacheForTest()
})

it('maps the live profile to a plan and caches it per token', async () => {
  request.mockImplementation(async () => profile('claude_max', 'default_claude_max_5x'))
  expect(await fetchClaudeProfilePlanType('token-a')).toBe('max_5x')
  expect(await fetchClaudeProfilePlanType('token-a')).toBe('max_5x')
  expect(request).toHaveBeenCalledTimes(1)
  request.mockImplementation(async () => profile('claude_pro', 'default_claude_ai'))
  expect(await fetchClaudeProfilePlanType('token-b')).toBe('pro')
})

it('returns undefined on an error so the stored credential plan is used', async () => {
  request.mockRejectedValueOnce(new Error('offline'))
  expect(await fetchClaudeProfilePlanType('token-c')).toBeUndefined()
  request.mockResolvedValueOnce(new Response('{}', { status: 401 }))
  clearClaudeProfilePlanCacheForTest()
  expect(await fetchClaudeProfilePlanType('token-c')).toBeUndefined()
})

it('ignores an unrecognised organization type so the stored plan stays', async () => {
  request.mockImplementation(async () => profile('claude_unknown', 'default_claude_ai'))
  expect(await fetchClaudeProfilePlanType('token-d')).toBeUndefined()
})

it('asks the request helper to skip the shared proxy backoff', async () => {
  request.mockImplementation(async () => profile('claude_pro', 'default_claude_ai'))
  await fetchClaudeProfilePlanType('token-e')
  expect(request.mock.calls[0][2]).toMatchObject({ skipProxyBackoff: true })
})
