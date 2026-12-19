import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import * as oauth from './claude-oauth-credentials'
import { finishRead, observeLogin, pruneClaudeUsageLogins } from './claude-usage-logins'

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

it.each(['cancel, A, B', 'cancel, B, A', 'A, cancel, B'])(
  'rereads fresh credentials for A when B cancels (%s)',
  async (order) => {
    const configDir = join(tmpdir(), `orca-cancel-${order}`)
    const read = (signal: AbortSignal) =>
      fetchActiveClaudeRateLimits({
        signal,
        authPreparation: {
          configDir,
          envPatch: { CLAUDE_CONFIG_DIR: configDir },
          provenance: 'managed'
        }
      })
    const snapshot = {
      token: 'old',
      source: 'credentials-file',
      hasRefreshableCredentials: false
    } as const
    const earlier = Promise.withResolvers<oauth.ClaudeOAuthCredentialReadResult>()
    const newer = Promise.withResolvers<oauth.ClaudeOAuthCredentialReadResult>()
    const spy = vi
      .spyOn(oauth, 'readClaudeOAuthCredentials')
      .mockReturnValueOnce(earlier.promise)
      .mockReturnValueOnce(newer.promise)
      .mockResolvedValue({ ...snapshot, token: 'fresh' })
    const sent: (string | null)[] = []
    setMainHttpClient({
      proxySession: () => null,
      async fetch(_url, init) {
        sent.push(new Headers(init?.headers).get('authorization'))
        return Response.json({ five_hour: { utilization: 37 } })
      }
    })
    try {
      const controller = new AbortController()
      const live = read(new AbortController().signal)
      const cancelled = read(controller.signal)
      if (order === 'A, cancel, B') {
        earlier.resolve(snapshot)
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      controller.abort()
      if (order === 'cancel, B, A') {
        newer.resolve(snapshot)
        await cancelled
        earlier.resolve(snapshot)
      } else {
        if (order === 'cancel, A, B') {
          earlier.resolve(snapshot)
        }
        await live
        newer.resolve(snapshot)
      }
      expect((await cancelled).error).toBe('Rate-limit fetch aborted')
      expect((await live).session?.usedPercent).toBe(37)
      expect(sent).toEqual(['Bearer fresh'])
    } finally {
      spy.mockRestore()
    }
  }
)

it.each(['before dispatch', 'after 401'])(
  'discards an old file read that completes %s of the replacement',
  async (order) => {
    const configDir = mkdtempSync(join(tmpdir(), 'orca-usage-rotation-'))
    const file = join(configDir, '.credentials.json')
    const replace = (accessToken: string) => {
      const next = join(configDir, 'new')
      writeFileSync(next, JSON.stringify({ claudeAiOauth: { accessToken } }))
      renameSync(next, file)
    }
    const read = () =>
      fetchActiveClaudeRateLimits({
        authPreparation: {
          configDir,
          envPatch: { CLAUDE_CONFIG_DIR: configDir },
          provenance: 'managed'
        }
      })
    const captured = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const ready = Promise.withResolvers<void>()
    const dispatch = Promise.withResolvers<void>()
    const original = oauth.readClaudeOAuthCredentials
    const spy = vi
      .spyOn(oauth, 'readClaudeOAuthCredentials')
      .mockImplementationOnce(async (options) => {
        const snapshot = await original(options)
        captured.resolve()
        await resume.promise
        return snapshot
      })
    const sent: string[] = []
    setMainHttpClient({
      proxySession: () => null,
      async fetch(_url, init) {
        const auth = new Headers(init?.headers).get('authorization') ?? ''
        if (auth === `Bearer new-${order}`) {
          ready.resolve()
          await dispatch.promise
        }
        init?.beforeSend?.()
        sent.push(auth)
        return new Response(null, { status: 401 })
      }
    })
    try {
      replace('old')
      const old = read()
      await captured.promise
      replace(`new-${order}`)
      const current = read()
      await ready.promise
      if (order === 'after 401') {
        dispatch.resolve()
        await current
      }
      resume.resolve()
      await old
      dispatch.resolve()
      expect((await current).usageMetadata?.attemptedSources).toEqual(['oauth'])
      expect((await read()).usageMetadata?.attemptedSources).toEqual([])
      expect(sent).toEqual([`Bearer new-${order}`])
    } finally {
      spy.mockRestore()
      rmSync(configDir, { recursive: true, force: true })
    }
  }
)

it('evicts idle ad-hoc rejections without retiring a surviving managed alias', () => {
  pruneClaudeUsageLogins([{ id: 'saved' }])
  const rejected = (home: string, token = home, accountId: string | null = null) => {
    const login = observeLogin(home, accountId, {
      token,
      source: 'credentials-file',
      hasRefreshableCredentials: false
    })
    if (!login) {
      throw new Error('Expected a login')
    }
    const held = !!login.rejected
    login.rejected = { revoked: false }
    finishRead(login)
    return held
  }
  try {
    expect(rejected('first-home')).toBe(false)
    expect(rejected('shared-home')).toBe(false)
    expect(rejected('managed', 'shared-home', 'saved')).toBe(true)
    for (let i = 0; i < 512; i++) {
      rejected(`path-${i}`)
    }
    expect(rejected('path-511')).toBe(true)
    expect(rejected('first-home')).toBe(false)
    expect(rejected('managed', 'shared-home', 'saved')).toBe(true)
    pruneClaudeUsageLogins([])
    expect(rejected('fresh', 'shared-home')).toBe(false)
  } finally {
    pruneClaudeUsageLogins([])
  }
})
