import { beforeEach, expect, it, vi } from 'vitest'

const network = vi.hoisted(() => ({ ready: false, prepare: vi.fn(), fetch: vi.fn() }))
// Only the network is faked: the profile lookup and requestClaudeOAuthEndpoint are real.
vi.mock('../../../network/proxy-settings', () => ({
  ensureElectronProxyFromEnvironment: network.prepare,
  isProxySessionApplicationReady: () => network.ready
}))
vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: network.fetch, proxySession: () => ({}) })
}))

import {
  claudeProfilePlanLookupsForTest,
  clearClaudeProfilePlanCacheForTest,
  readClaudeProfilePlanType
} from './claude-oauth-profile-plan'

beforeEach(() => {
  network.ready = false
  network.prepare.mockReset()
  network.fetch.mockReset()
  clearClaudeProfilePlanCacheForTest()
})

it('sends no profile request and prepares no proxy while the proxy policy is not settled', async () => {
  network.fetch.mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          organization: { organization_type: 'claude_pro', rate_limit_tier: 'default_claude_ai' }
        })
      )
  )
  expect(readClaudeProfilePlanType('token-proxy')).toBeUndefined()
  await claudeProfilePlanLookupsForTest()
  expect(network.fetch).not.toHaveBeenCalled()
  expect(network.prepare).not.toHaveBeenCalled()
  // A skip, not a failure: the next poll looks up again without the retry pause.
  network.ready = true
  readClaudeProfilePlanType('token-proxy')
  await claudeProfilePlanLookupsForTest()
  expect(network.fetch).toHaveBeenCalledTimes(1)
  expect(network.prepare).not.toHaveBeenCalled()
  expect(readClaudeProfilePlanType('token-proxy')).toBe('pro')
})
