import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import { fetchInactiveClaudeAccountUsage } from './claude-managed-account-usage'
import {
  claudeProfilePlanLookupsForTest,
  clearClaudeProfilePlanCacheForTest
} from './claude-oauth-profile-plan'
import * as admission from './claude-usage-admission'
import { clearClaudeUsageAdmissionForTests } from './claude-usage-admission'
import { REUSE_WINDOW_MS, setClaudeUsageAdmissionRandomForTests } from './claude-usage-holds'

const state = vi.hoisted(() => ({ dir: '', token: '', refreshTokenHash: '' }))
// Only the login and the network are faked: readLogin, the active fetch and the profile lookup are real.
vi.mock('./claude-oauth-credentials', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readClaudeOAuthCredentials: async () => ({
    token: state.token,
    hasRefreshableCredentials: true,
    source: 'credentials-file',
    ...(state.refreshTokenHash ? { refreshTokenHash: state.refreshTokenHash } : {})
  }),
  resolveClaudeOAuthCredentialReadOptions: (auth?: { configDir: string }) =>
    auth && { credentialsFileConfigDir: auth.configDir }
}))
vi.mock('../../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({
    accountUsagePreparation: () => ({
      configDir: state.dir,
      envPatch: { CLAUDE_CONFIG_DIR: state.dir },
      provenance: 'profile:acct-1'
    })
  }),
  getClaudeWslProfileRouter: () => null
}))
vi.mock('../../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => join(state.dir, 'managed-settings.json')
}))
vi.mock('../../../codex-cli/command', () => ({ resolveClaudeCommandAsync: async () => '/bin/cl' }))
vi.mock('../../../claude/cli-capabilities/claude-hook-event-versions', () => ({
  probeRecentClaudeCliVersion: async () => {
    await cliVersionProbe.gate
    return '2.1.500'
  }
}))

const cliVersionProbe = vi.hoisted(() => ({ gate: Promise.resolve() }))

const profileSends: string[] = []
let usageSends = 0

beforeEach(() => {
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    vi.stubEnv(key, '')
  }
  state.dir = mkdtempSync(join(tmpdir(), 'orca-claude-profile-skip-'))
  state.token = 'tok-profile-skip'
  state.refreshTokenHash = ''
  clearClaudeUsageAdmissionForTests()
  clearClaudeProfilePlanCacheForTest()
  setClaudeUsageAdmissionRandomForTests(() => 0)
  setMainHttpClient({
    fetch: async (url, init) => {
      init?.beforeSend?.()
      if (String(url).includes('/api/oauth/profile')) {
        profileSends.push(String(url))
        return Response.json({
          organization: { organization_type: 'claude_pro', rate_limit_tier: 'default_claude_ai' }
        })
      }
      usageSends += 1
      return Response.json({ five_hour: { utilization: 12 } })
    },
    proxySession: () => null
  })
})

afterEach(() => {
  profileSends.length = 0
  usageSends = 0
  clearClaudeUsageAdmissionForTests()
  clearClaudeProfilePlanCacheForTest()
  setMainHttpClient(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(state.dir, { recursive: true, force: true })
})

it('hands the background stop check from readLogin to the profile lookup', async () => {
  let skipBackground = true
  const read = () =>
    fetchInactiveClaudeAccountUsage(
      { id: 'acct-1' },
      {
        shouldCancelBeforeSend: () => false,
        shouldSkipBackgroundSend: () => skipBackground
      }
    )
  expect((await read()).status).toBe('ok')
  await claudeProfilePlanLookupsForTest()
  // The send check would let it through; only the background check held it back.
  expect(profileSends).toHaveLength(0)
  skipBackground = false
  clearClaudeUsageAdmissionForTests()
  expect((await read()).status).toBe('ok')
  await claudeProfilePlanLookupsForTest()
  expect(profileSends).toHaveLength(1)
  clearClaudeUsageAdmissionForTests()
  expect((await read()).planType).toBe('pro')
})

it('sends the profile lookup by the background check alone, not the send check', async () => {
  const read = await fetchInactiveClaudeAccountUsage(
    { id: 'acct-1' },
    {
      // The usage read has gone out, so the send check would now cancel a send.
      shouldCancelBeforeSend: () => usageSends > 0,
      shouldSkipBackgroundSend: () => false
    }
  )
  expect(read.status).toBe('ok')
  await claudeProfilePlanLookupsForTest()
  expect(profileSends).toHaveLength(1)
})

it('carries the confirmed plan to a refreshed access token of the same login', async () => {
  let skipBackground = false
  state.refreshTokenHash = 'refresh-hash-1'
  const read = () =>
    fetchInactiveClaudeAccountUsage(
      { id: 'acct-1' },
      { shouldCancelBeforeSend: () => false, shouldSkipBackgroundSend: () => skipBackground }
    )
  expect((await read()).status).toBe('ok')
  await claudeProfilePlanLookupsForTest()
  expect(profileSends).toHaveLength(1)
  // The access token was refreshed; its own lookup is held back, so only the login can tell.
  state.token = 'tok-profile-skip-refreshed'
  skipBackground = true
  clearClaudeUsageAdmissionForTests()
  expect((await read()).planType).toBe('pro')
  await claudeProfilePlanLookupsForTest()
  expect(profileSends).toHaveLength(1)
})

it("skips the grant and profile requests when they no longer resolve to the usage request's account proxy", async () => {
  const settingsFile = join(state.dir, 'settings.json')
  const HTTPS_PROXY = 'http://127.0.0.1:7890'
  const settings = JSON.stringify({ env: { HTTPS_PROXY } })
  const sends: string[] = []
  let settingsAfterUsage = '{'
  const answer = (route: string) => async (url: string) => {
    const isGrant = url.includes('cedar_ember')
    const isProfile = url.includes('/api/oauth/profile')
    sends.push(`${isGrant ? 'grant' : isProfile ? 'profile' : 'usage'} ${route}`)
    if (isGrant) {
      return Response.json({ cedar_ember: { eligible: true, grants: [] } })
    }
    if (!isProfile) {
      writeFileSync(settingsFile, settingsAfterUsage)
      return Response.json({ five_hour: { utilization: 12 } })
    }
    return Response.json({ organization: { organization_type: 'claude_pro' } })
  }
  setMainHttpClient({
    fetch: answer('app-wide'),
    fetchThroughProxy: (proxy, url) => answer(`${proxy.httpProxyUrl}`)(url),
    proxySession: () => null
  })
  const readInactive = () => fetchInactiveClaudeAccountUsage({ id: 'acct-1' })
  // Only an active account's read asks for grants.
  const readActive = () =>
    fetchActiveClaudeRateLimits({
      authPreparation: { configDir: state.dir, envPatch: {}, provenance: 'profile:acct-1' },
      explicit: true
    })
  const sendsOf = async (read: typeof readInactive, atUsage = settings) => {
    sends.length = 0
    writeFileSync(settingsFile, atUsage)
    clearClaudeUsageAdmissionForTests()
    expect((await read()).status).toBe('ok')
    await claudeProfilePlanLookupsForTest()
    return [...sends]
  }
  expect(await sendsOf(readInactive)).toEqual([`usage ${HTTPS_PROXY}`])
  // Unreadable, another address, and only another bypass list.
  for (const env of [
    null,
    { HTTPS_PROXY: 'http://127.0.0.1:7891' },
    { HTTPS_PROXY, NO_PROXY: 'internal.test' }
  ]) {
    settingsAfterUsage = env ? JSON.stringify({ env }) : '{'
    expect(await sendsOf(readActive)).toEqual([`usage ${HTTPS_PROXY}`])
  }
  // A proxy added after a usage request that had none is another route too.
  settingsAfterUsage = settings
  expect(await sendsOf(readActive, '{}')).toEqual(['usage app-wide'])
  // A skip, not a failure: the next refresh asks again, through the account's proxy.
  settingsAfterUsage = settings
  expect(await sendsOf(readActive)).toEqual([
    `usage ${HTTPS_PROXY}`,
    `grant ${HTTPS_PROXY}`,
    `profile ${HTTPS_PROXY}`
  ])
  clearClaudeProfilePlanCacheForTest()
  expect(await sendsOf(readInactive)).toEqual([`usage ${HTTPS_PROXY}`, `profile ${HTTPS_PROXY}`])
})

it("does not join a grant request that is going another route than this read's usage", async () => {
  const sends: string[] = []
  const answer = (route: string) => async (url: string) => {
    const isGrant = url.includes('cedar_ember')
    if (url.includes('/api/oauth/profile')) {
      return Response.json({})
    }
    sends.push(`${isGrant ? 'grant' : 'usage'} ${route}`)
    return Response.json(
      isGrant ? { cedar_ember: { eligible: true, grants: [] } } : { five_hour: { utilization: 12 } }
    )
  }
  setMainHttpClient({
    fetch: answer('app-wide'),
    fetchThroughProxy: (_proxy, url) => answer('account proxy')(url),
    proxySession: () => null
  })
  const read = () =>
    fetchActiveClaudeRateLimits({
      authPreparation: { configDir: state.dir, envPatch: {}, provenance: 'profile:acct-1' },
      explicit: true
    })
  const admitted = vi.spyOn(admission, 'admitClaudeRead')
  let openGate = () => {}
  cliVersionProbe.gate = new Promise<void>((resolve) => (openGate = resolve))
  const first = read()
  await vi.waitFor(() => expect(sends).toEqual(['usage app-wide']))
  writeFileSync(
    join(state.dir, 'settings.json'),
    JSON.stringify({ env: { HTTPS_PROXY: 'http://127.0.0.1:7890' } })
  )
  // Past the reuse window, so the second read asks for usage again while the first waits for its grant.
  const later = Date.now() + REUSE_WINDOW_MS + 1
  vi.spyOn(Date, 'now').mockReturnValue(later)
  const second = read()
  // Both reads have asked for usage and then for grants.
  await vi.waitFor(() => expect(admitted).toHaveBeenCalledTimes(4))
  openGate()
  await Promise.all([first, second])
  expect(sends).toEqual(['usage app-wide', 'usage account proxy', 'grant account proxy'])
})
