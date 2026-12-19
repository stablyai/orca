import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'

vi.mock('../../../claude-accounts/runtime-auth/keychain', () => ({
  readActiveClaudeKeychainCredentialsStrict: async () => null
}))

afterEach(() => setMainHttpClient(null))

it('retries a proxy denial but holds a 401 until an identical login file is replaced', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'orca-usage-login-'))
  const file = join(configDir, '.credentials.json')
  const raw = JSON.stringify({
    claudeAiOauth: {
      accessToken: 'unchanged',
      refreshToken: 'refresh',
      expiresAt: 4_100_000_000
    }
  })
  const read = () =>
    fetchActiveClaudeRateLimits({
      authPreparation: {
        configDir,
        envPatch: { CLAUDE_CONFIG_DIR: configDir },
        provenance: 'managed'
      }
    })
  const fetch = vi
    .fn(async () => Response.json({ five_hour: { utilization: 12 } }))
    .mockResolvedValueOnce(new Response('<html>Forbidden</html>', { status: 403 }))
    .mockResolvedValueOnce(Response.json({ five_hour: { utilization: 12 } }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  setMainHttpClient({ fetch, proxySession: () => null })
  try {
    writeFileSync(file, raw)
    expect((await read()).status).toBe('error')
    expect((await read()).session?.usedPercent).toBe(12)
    expect((await read()).usageMetadata?.attemptedSources).toEqual(['oauth'])
    expect((await read()).usageMetadata?.attemptedSources).toEqual([])
    writeFileSync(join(configDir, 'new'), raw)
    renameSync(join(configDir, 'new'), file)
    expect((await read()).session?.usedPercent).toBe(12)
    expect(fetch).toHaveBeenCalledTimes(4)
  } finally {
    rmSync(configDir, { recursive: true, force: true })
  }
})
