import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { BYTE_ORDER_MARK } from '../../../shared/text/byte-order-mark'
import {
  isCodexAuthFreshForAppServer,
  readCodexBackendTokens,
  readCodexStoredLogin
} from './codex/codex-backend-auth'
import { readCopilotCliLogin } from './copilot/copilot-cli-config'
import { readGrokAuthSession } from './grok/grok-auth'
import { fetchKimiRateLimits } from './kimi/kimi-fetcher'
import { readZcodeUsageCredentials } from './zcode/zcode-usage-credentials'

let dir: string | undefined

afterEach(async () => {
  vi.unstubAllEnvs()
  if (dir) {
    await rm(dir, { recursive: true, force: true })
    dir = undefined
  }
})

it('reads BOM-prefixed Codex auth.json across token, freshness, and login checks', async () => {
  dir = await mkdtemp(join(tmpdir(), 'codex-auth-bom-'))
  const exp = Math.floor(Date.now() / 1000) + 3600
  const payload = Buffer.from(JSON.stringify({ exp })).toString('base64url')
  const jwt = `eyJhbGciOiJub25lIn0.${payload}.sig`
  await writeFile(
    join(dir, 'auth.json'),
    `${BYTE_ORDER_MARK}${JSON.stringify({
      last_refresh: new Date().toISOString(),
      tokens: { access_token: jwt, account_id: 'acct-bom' }
    })}`
  )
  const signal = new AbortController().signal
  expect(await readCodexBackendTokens({ codexHomePath: dir }, signal)).toEqual({
    accessToken: jwt,
    accountId: 'acct-bom'
  })
  expect(await isCodexAuthFreshForAppServer({ codexHomePath: dir }, signal)).toBe(true)
  expect(await readCodexStoredLogin(dir, signal)).toContain(jwt)
})

it('reads BOM-prefixed Grok auth.json', async () => {
  dir = await mkdtemp(join(tmpdir(), 'grok-auth-bom-'))
  vi.stubEnv('GROK_HOME', dir)
  await writeFile(
    join(dir, 'auth.json'),
    `${BYTE_ORDER_MARK}${JSON.stringify({
      'https://auth.x.ai': { key: 'grok-bom-token', email: 'bom@example.com' }
    })}`
  )
  expect(readGrokAuthSession()).toMatchObject({
    status: 'ok',
    session: { accessToken: 'grok-bom-token', email: 'bom@example.com' }
  })
})

it('reads BOM-prefixed Zcode config.json', async () => {
  dir = await mkdtemp(join(tmpdir(), 'zcode-config-bom-'))
  const configPath = join(dir, 'config.json')
  await writeFile(
    configPath,
    `${BYTE_ORDER_MARK}${JSON.stringify({
      model: 'zai/glm-4.7',
      provider: {
        zai: { options: { apiKey: 'zcode-bom-key', baseURL: 'https://api.z.ai/api/paas/v4' } }
      }
    })}`
  )
  expect(readZcodeUsageCredentials({ configPath })).toMatchObject({
    status: 'ok',
    credentials: {
      apiKey: 'zcode-bom-key',
      quotaUrl: 'https://api.z.ai/api/monitor/usage/quota/limit'
    }
  })
})

it('reads BOM-prefixed Kimi credentials json', async () => {
  dir = await mkdtemp(join(tmpdir(), 'kimi-creds-bom-'))
  await mkdir(join(dir, 'credentials'), { recursive: true })
  await writeFile(
    join(dir, 'credentials', 'kimi-code.json'),
    `${BYTE_ORDER_MARK}${JSON.stringify({ access_token: 'kimi-bom-token', expires_at: 1 })}`
  )
  // Expired token proves JSON parsed cleanly before any network request is made.
  const res = await fetchKimiRateLimits({ home: { runtime: 'host', wslDistro: null, path: dir } })
  expect(res).toMatchObject({
    status: 'error',
    usageMetadata: { failureKind: 'delegated-refresh-required' }
  })
})

it('reads BOM-prefixed Copilot CLI config.json', async () => {
  dir = await mkdtemp(join(tmpdir(), 'copilot-config-bom-'))
  const configPath = join(dir, 'config.json')
  await writeFile(
    configPath,
    `${BYTE_ORDER_MARK}${JSON.stringify({ lastLoggedInUser: { login: 'octocat', host: 'github.com' } })}`
  )
  expect(await readCopilotCliLogin(configPath)).toEqual({ login: 'octocat', host: 'github.com' })
})
