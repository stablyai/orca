import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PROXY_ENVIRONMENT_KEYS } from '../../../shared/network/network-proxy'
import { setMainHttpClient } from '../../network/http-client'
import {
  claudeProfilePlanLookupsForTest,
  clearClaudeProfilePlanCacheForTest
} from '../providers/claude/claude-oauth-profile-plan'
import { clearClaudeUsageAdmissionForTests } from '../providers/claude/claude-usage-admission'
import { CredentialChangeWatcher } from './credential-change-fingerprint'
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
vi.mock('../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => '/accounts/no-managed-settings.json'
}))
vi.mock('../../codex-cli/command', () => ({ resolveClaudeCommandAsync: async () => '/bin/cl' }))
vi.mock('../../claude/cli-capabilities/claude-hook-event-versions', () => ({
  probeRecentClaudeCliVersion: async () => '2.1.500'
}))

const ACCOUNT = { configDir: '/accounts/a', envPatch: {}, provenance: 'profile:a' }

beforeEach(() => {
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    vi.stubEnv(key, '')
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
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
  service.setClaudeAuthPreparationResolver(async () => ACCOUNT)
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

function switchableUsage() {
  const sends: string[] = []
  const usage = { enabled: true, onUsageSend: () => {} }
  const service = new RateLimitService()
  service.setClaudeOAuthUsageEnabledResolver(() => usage.enabled)
  service.setProviderUsagePolicyResolver((p) => (p === 'claude' ? 'enabled' : 'disabled'))
  service.setClaudeAuthPreparationResolver(async () => ACCOUNT)
  setMainHttpClient({
    fetch: async (url, init) => {
      init?.beforeSend?.()
      const isUsage = !url.includes('cedar_ember') && !url.includes('/api/oauth/profile')
      sends.push(isUsage ? 'usage' : 'optional')
      if (isUsage) {
        usage.onUsageSend()
      }
      return Response.json({ five_hour: { utilization: 95 } })
    },
    proxySession: () => null
  })
  const turnOff = () => {
    usage.enabled = false
    service.discardClaudeOAuthUsage()
  }
  return { sends, usage, service, turnOff }
}

it('sends nothing when usage is turned off while a full refresh checks the login file', async () => {
  const { sends, service, turnOff } = switchableUsage()
  vi.spyOn(CredentialChangeWatcher.prototype, 'watchFullCycleHost').mockImplementationOnce(
    async () => {
      turnOff()
      return false
    }
  )
  try {
    await service.refresh()
    await claudeProfilePlanLookupsForTest()
    expect(sends).toEqual([])
    expect(service.usageReading('claude')?.status).toBe('unavailable')
  } finally {
    service.stop()
  }
})

it('sends no further request of a target read once usage is turned off', async () => {
  const { sends, usage, service, turnOff } = switchableUsage()
  const read = () =>
    service.readUsageForRuntimeTarget(
      { runtime: 'host', wslDistro: null },
      ['claude'],
      () => ({ claude: 'a', codex: null }),
      true
    )
  const off = { claude: { accountId: 'a', reading: null } }
  try {
    usage.onUsageSend = turnOff
    expect(await read()).toEqual(off)
    expect(sends).toEqual(['usage'])
    usage.enabled = true
    service.setClaudeAuthPreparationResolver(async () => {
      turnOff()
      return ACCOUNT
    })
    expect(await read()).toEqual(off)
    expect(sends).toEqual(['usage'])
  } finally {
    service.stop()
  }
})
