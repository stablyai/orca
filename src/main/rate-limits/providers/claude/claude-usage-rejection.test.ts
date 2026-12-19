import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import { pruneClaudeUsageLogins } from './claude-usage-logins'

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

it('keeps a 401 for surviving aliases and releases it when the last home is removed', async () => {
  const read = (id: string) => {
    const configDir = join(root, id)
    return fetchActiveClaudeRateLimits({
      authPreparation: {
        configDir,
        envPatch: { CLAUDE_CONFIG_DIR: configDir },
        provenance: 'managed',
        readingAccount: { accountId: id, runtime: 'host', wslDistro: null }
      }
    })
  }
  const root = mkdtempSync(join(tmpdir(), 'orca-usage-alias-'))
  const fetch = vi
    .fn(async () => Response.json({ five_hour: { utilization: 23 } }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  setMainHttpClient({ fetch, proxySession: () => null })
  try {
    for (const id of ['first', 'alias', 'new']) {
      mkdirSync(join(root, id))
      writeFileSync(
        join(root, id, '.credentials.json'),
        JSON.stringify({
          claudeAiOauth: { accessToken: 'shared', expiresAt: 4_100_000_000 }
        })
      )
    }
    pruneClaudeUsageLogins([{ id: 'first' }, { id: 'alias' }])
    expect((await read('first')).usageMetadata?.attemptedSources).toEqual(['oauth'])
    expect((await read('alias')).usageMetadata?.attemptedSources).toEqual([])
    pruneClaudeUsageLogins([{ id: 'alias' }])
    expect((await read('alias')).usageMetadata?.attemptedSources).toEqual([])
    pruneClaudeUsageLogins([])
    pruneClaudeUsageLogins([{ id: 'new' }])
    expect((await read('new')).session?.usedPercent).toBe(23)
    expect(fetch).toHaveBeenCalledTimes(2)
  } finally {
    pruneClaudeUsageLogins([])
    rmSync(root, { recursive: true, force: true })
  }
})
