import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import {
  claudeProfilePlanLookupsForTest,
  clearClaudeProfilePlanCacheForTest
} from './claude-oauth-profile-plan'
import { clearClaudeUsageAdmissionForTests } from './claude-usage-admission'

// Only the login and the network are faked: the grant denial records its hold on the real path.
vi.mock('./claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => ({
    token: 'tok-grant-denial',
    source: 'credentials-file'
  }),
  resolveClaudeOAuthCredentialReadOptions: () => undefined
}))
vi.mock('../../../codex-cli/command', () => ({ resolveClaudeCommandAsync: async () => '/bin/cl' }))
vi.mock('../../../claude/cli-capabilities/claude-hook-event-versions', () => ({
  probeRecentClaudeCliVersion: async () => '2.1.500'
}))

const sends: string[] = []
let dir = ''

beforeEach(() => {
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    vi.stubEnv(key, '')
  }
  dir = mkdtempSync(join(tmpdir(), 'orca-claude-profile-grant-'))
  clearClaudeUsageAdmissionForTests()
  clearClaudeProfilePlanCacheForTest()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  sends.length = 0
  clearClaudeUsageAdmissionForTests()
  clearClaudeProfilePlanCacheForTest()
  setMainHttpClient(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it.each([
  [200, 1],
  // A grant's 400 holds only the grant endpoint, so the profile still asks.
  [400, 1],
  [401, 0],
  [403, 0]
])('after a usage read and a grant answering %i, sends %i profile requests', async (st, n) => {
  setMainHttpClient({
    fetch: async (url) => {
      sends.push(String(url))
      if (String(url).includes('/api/oauth/profile')) {
        return Response.json({
          organization: { organization_type: 'claude_pro', rate_limit_tier: 'default_claude_ai' }
        })
      }
      if (String(url).includes('cedar_ember=1')) {
        return st === 200 ? Response.json({ cedar_ember: {} }) : new Response('x', { status: st })
      }
      return Response.json({ five_hour: { utilization: 95 } })
    },
    proxySession: () => null
  })
  const auth = { configDir: dir, envPatch: { CLAUDE_CONFIG_DIR: dir }, provenance: 'profile:a1' }
  const usage = await fetchActiveClaudeRateLimits({ authPreparation: auth })
  await claudeProfilePlanLookupsForTest()
  expect(sends.filter((u) => u.includes('cedar_ember=1'))).toHaveLength(1)
  expect(sends.filter((u) => u.includes('/api/oauth/profile'))).toHaveLength(n)
  expect(usage.status).toBe('ok')
  expect(usage.session?.usedPercent).toBe(95)
})
