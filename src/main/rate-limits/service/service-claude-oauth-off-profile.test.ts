import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import {
  claudeProfilePlanLookupsForTest,
  clearClaudeProfilePlanCacheForTest
} from '../providers/claude/claude-oauth-profile-plan'
import { clearClaudeUsageAdmissionForTests } from '../providers/claude/claude-usage-admission'
import { RateLimitService } from './rate-limit-service'

// Only the login and the network are faked: the scoped read and the profile lookup are real.
vi.mock('../providers/claude/claude-oauth-credentials', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readClaudeOAuthCredentials: async () => ({
    token: 'tok-oauth-off',
    hasRefreshableCredentials: true,
    source: 'credentials-file'
  })
}))

afterEach(() => {
  clearClaudeUsageAdmissionForTests()
  clearClaudeProfilePlanCacheForTest()
  setMainHttpClient(null)
})

it('never sends a waiting profile lookup once OAuth usage is turned off, even when it is back on', async () => {
  const waiting = Promise.withResolvers<void>()
  const proxyReady = Promise.withResolvers<void>()
  let profileSends = 0
  setMainHttpClient({
    fetch: async (url, init) => {
      if (!url.includes('/api/oauth/profile')) {
        return Response.json({ five_hour: { utilization: 12 } })
      }
      waiting.resolve()
      await proxyReady.promise
      init?.beforeSend?.()
      profileSends += 1
      return Response.json({ organization: { organization_type: 'claude_pro' } })
    },
    proxySession: () => null
  })
  let enabled = true
  const service = new RateLimitService()
  service.setClaudeOAuthUsageEnabledResolver(() => enabled)
  service.setClaudeAuthPreparationResolver(async () => ({
    configDir: '/accounts/a',
    envPatch: {},
    provenance: 'profile:a'
  }))
  const read = () =>
    service.readUsageForRuntimeTarget({ runtime: 'host', wslDistro: null }, ['claude'], () => ({
      claude: 'a',
      codex: null
    }))
  try {
    expect((await read()).claude?.reading?.status).toBe('ok')
    await waiting.promise
    enabled = false
    service.discardClaudeOAuthUsage()
    enabled = true
    proxyReady.resolve()
    await claudeProfilePlanLookupsForTest()
    expect(profileSends).toBe(0)
    // A read started after usage is back on looks the plan up again.
    await read()
    await claudeProfilePlanLookupsForTest()
    expect(profileSends).toBe(1)
  } finally {
    service.stop()
  }
})
