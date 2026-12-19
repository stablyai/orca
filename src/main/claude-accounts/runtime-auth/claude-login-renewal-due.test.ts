import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runClaudeListing } from '../../claude/model-catalog/claude-model-catalog-probe'
import { AgentModelCatalogListingStoppedError } from '../../native-chat/agent-model-catalog/agent-model-catalog-failures'
import { claudeHelperLoginProblem } from './claude-login-renewal-due'
import { parseClaudeOAuthCredentialsJson } from '../../rate-limits/providers/claude/claude-oauth-credentials'

vi.mock('./keychain', () => ({ readActiveClaudeKeychainCredentialsStrict: async () => null }))

let dir: string
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
  dir = await mkdtemp(join(tmpdir(), 'orca-claude-renewal-'))
})
afterEach(async () => {
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

it.each([
  [1_800_003_600, 1_799_999_000],
  [1_800_003_600_000, 1_799_999_000_000],
  ['1800003600', '1799999000'],
  ['1800003600000', '1799999000000']
])('checks both access and refresh expiry for %s', async (future, past) => {
  async function check(expiresAt: number | string, refreshTokenExpiresAt: number | string) {
    await writeFile(
      join(dir, '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt, refreshTokenExpiresAt }
      })
    )
    return claudeHelperLoginProblem({ CLAUDE_CONFIG_DIR: dir }, dir)
  }
  expect(await check(future, future)).toBeNull()
  expect(await check(past, future)).toContain('renewal')
  expect(await check(future, past)).toContain('sign-in')
})

it('preserves small millisecond clocks and ignores nonfinite strings', () => {
  const parsed = parseClaudeOAuthCredentialsJson(
    '{"claudeAiOauth":{"expiresAt":"987654321","refreshTokenExpiresAt":"Infinity"}}',
    'credentials-file'
  )
  expect(parsed.accessTokenExpiresAt).toBe(987654321)
  expect(parsed.refreshTokenExpiresAt).toBeUndefined()
})

it('only bypasses a due stored login for enabled third-party providers', async () => {
  await writeFile(
    join(dir, '.credentials.json'),
    JSON.stringify({
      claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: 1_800_000_000 }
    })
  )
  const env = { CLAUDE_CONFIG_DIR: dir }
  expect(await claudeHelperLoginProblem({ ...env, CLAUDE_CODE_USE_BEDROCK: 'off' }, dir)).toContain(
    'renewal'
  )
  for (const key of [
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_FOUNDRY',
    'CLAUDE_CODE_USE_VERTEX'
  ]) {
    expect(await claudeHelperLoginProblem({ ...env, [key]: '1' }, dir)).toBeNull()
  }
})

it('stops catalog listing for expired access even without a refresh token', async () => {
  await writeFile(
    join(dir, '.credentials.json'),
    '{"claudeAiOauth":{"accessToken":"a","expiresAt":1799999000}}'
  )
  const runListing = vi.fn(async () => '')
  await expect(
    runClaudeListing(
      {
        resolveInheritedEnv: async () => ({ PATH: dir }),
        resolveCommand: () => ({ command: process.execPath, prefixArgs: [] }),
        resolveAuthPolicy: () => ({ account: 'system' }),
        runListing
      },
      { accountHomePath: dir, site: 'claude-model-catalog-probe', stdin: '' }
    )
  ).rejects.toBeInstanceOf(AgentModelCatalogListingStoppedError)
  expect(runListing).not.toHaveBeenCalled()
})
