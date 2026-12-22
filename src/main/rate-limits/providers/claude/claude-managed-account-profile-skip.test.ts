import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import { fetchInactiveClaudeAccountUsage } from './claude-managed-account-usage'
import {
  claudeProfilePlanLookupsForTest,
  clearClaudeProfilePlanCacheForTest
} from './claude-oauth-profile-plan'
import { clearClaudeUsageAdmissionForTests } from './claude-usage-admission'
import { setClaudeUsageAdmissionRandomForTests } from './claude-usage-holds'

const state = vi.hoisted(() => ({ dir: '' }))
// Only the login and the network are faked: readLogin, the active fetch and the profile lookup are real.
vi.mock('./claude-oauth-credentials', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readClaudeOAuthCredentials: async () => ({
    token: 'tok-profile-skip',
    hasRefreshableCredentials: true,
    source: 'credentials-file'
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
  probeRecentClaudeCliVersion: async () => '2.1.500'
}))

const profileSends: string[] = []

beforeEach(() => {
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    vi.stubEnv(key, '')
  }
  state.dir = mkdtempSync(join(tmpdir(), 'orca-claude-profile-skip-'))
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
      return Response.json({ five_hour: { utilization: 12 } })
    },
    proxySession: () => null
  })
})

afterEach(() => {
  profileSends.length = 0
  clearClaudeUsageAdmissionForTests()
  clearClaudeProfilePlanCacheForTest()
  setMainHttpClient(null)
  vi.unstubAllEnvs()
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
