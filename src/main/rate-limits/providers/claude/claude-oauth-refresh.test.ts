import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { refreshIdleClaudeLogin } from './claude-oauth-refresh'

const roots: string[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

// Refresh tokens rotate on use: renewing under a running Claude, or beside its own refresh, signs
// that account out. The file is Claude's, so every field it keeps must survive the write.
it('renews only an idle folder under the lock, keeping the rest of the login', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'claude-refresh-'))
  roots.push(folder)
  const credentials = join(folder, '.credentials.json')
  const stored = {
    claudeAiOauth: {
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
      expiresAt: 1,
      scopes: ['user:inference'],
      subscriptionType: 'max'
    },
    other: { kept: true }
  }
  writeFileSync(credentials, JSON.stringify(stored))
  const fetchMock = vi.fn(async () =>
    Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 })
  )
  vi.stubGlobal('fetch', fetchMock)

  mkdirSync(join(folder, 'sessions'))
  writeFileSync(join(folder, 'sessions', `${process.pid}.json`), '{}')
  expect(await refreshIdleClaudeLogin(folder)).toBe('in-use')
  rmSync(join(folder, 'sessions'), { recursive: true })

  mkdirSync(join(folder, '.oauth_refresh.lock'))
  expect(await refreshIdleClaudeLogin(folder)).toBe('locked')
  rmSync(join(folder, '.oauth_refresh.lock'), { recursive: true })
  expect(fetchMock).not.toHaveBeenCalled()
  expect(JSON.parse(readFileSync(credentials, 'utf8'))).toEqual(stored)

  vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  expect(await refreshIdleClaudeLogin(folder)).toBe('refreshed')
  const written = JSON.parse(readFileSync(credentials, 'utf8'))
  expect(written.other).toEqual({ kept: true })
  expect(written.claudeAiOauth).toMatchObject({
    accessToken: 'new-access',
    refreshToken: 'new-refresh',
    scopes: ['user:inference'],
    subscriptionType: 'max'
  })
  expect(written.claudeAiOauth.expiresAt).toBe(1_000_000 + 3_600_000)
  expect(existsSync(join(folder, '.oauth_refresh.lock'))).toBe(false)
  if (process.platform !== 'win32') {
    expect(statSync(credentials).mode & 0o777).toBe(0o600)
  }
})

// Only an explicit refusal means the login expired; an outage or rate limit must be retried and
// must not read as "sign in again". A caller that has already aborted starts no rotation.
it('tells a refused token from a transient failure and does not send after an abort', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'claude-refresh-'))
  roots.push(folder)
  const credentials = join(folder, '.credentials.json')
  const stored = { claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: 1 } }
  writeFileSync(credentials, JSON.stringify(stored))
  const fetchMock = vi.fn(async () => new Response('no', { status: 503 }))
  vi.stubGlobal('fetch', fetchMock)

  expect(await refreshIdleClaudeLogin(folder)).toBe('failed')
  fetchMock.mockResolvedValueOnce(new Response('no', { status: 429 }))
  expect(await refreshIdleClaudeLogin(folder)).toBe('failed')
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
  expect(await refreshIdleClaudeLogin(folder)).toBe('rejected')
  expect(fetchMock).toHaveBeenCalledTimes(3)

  fetchMock.mockClear()
  expect(await refreshIdleClaudeLogin(folder, AbortSignal.abort())).toBe('failed')
  expect(fetchMock).not.toHaveBeenCalled()
  expect(JSON.parse(readFileSync(credentials, 'utf8'))).toEqual(stored)
})
