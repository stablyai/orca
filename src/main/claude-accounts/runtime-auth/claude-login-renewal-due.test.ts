import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeKeychainService } from './keychain'
import {
  checkClaudeLogin,
  claudeLoginRenewalDue,
  claudeLoginPaths
} from './claude-login-renewal-due'

const NOW = 1_800_000_000_000
const MINUTE = 60_000

describe('claudeLoginRenewalDue', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'orca-claude-renewal-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function due(oauth: Record<string, unknown> | null, now = NOW): Promise<boolean> {
    if (oauth) {
      await writeFile(
        path.join(dir, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'a', ...oauth } })
      )
    }
    return claudeLoginRenewalDue({ CLAUDE_CONFIG_DIR: dir }, now)
  }

  it('keeps the literal config spelling for the Keychain item beside a resolved folder', () => {
    const paths = claudeLoginPaths({ CLAUDE_CONFIG_DIR: './profile/' }, dir)
    expect(paths.configDir).toBe(path.join(dir, 'profile'))
    expect(claudeKeychainService(paths.keychainConfigDir)).toBe('Claude Code-credentials-fc3c83f1')
  })

  it('checks a relative login folder in each child cwd even after caching a valid login', async () => {
    await due({ refreshToken: 'r', expiresAt: NOW + 30 * MINUTE })
    const env = { CLAUDE_CONFIG_DIR: '.' }
    expect((await checkClaudeLogin(env, NOW, undefined, dir)).due).toBe(false)
    const other = await mkdtemp(path.join(dir, 'other-'))
    await writeFile(
      path.join(other, '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: NOW - MINUTE }
      })
    )
    expect((await checkClaudeLogin(env, NOW, undefined, other)).due).toBe(true)
  })

  it('holds helper runs only while starting one would spend the refresh token', async () => {
    expect(await due({ refreshToken: 'r', expiresAt: NOW - MINUTE })).toBe(true)
    // Bedrock never renews the stored login; Claude reads `off` as disabled.
    const env = { CLAUDE_CONFIG_DIR: dir }
    expect(await claudeLoginRenewalDue({ ...env, CLAUDE_CODE_USE_BEDROCK: '1' }, NOW)).toBe(false)
    expect(await claudeLoginRenewalDue({ ...env, CLAUDE_CODE_USE_BEDROCK: 'off' }, NOW)).toBe(true)
    expect(await due({ refreshToken: 'r', expiresAt: NOW + 9 * MINUTE })).toBe(true)
    expect(await due({ refreshToken: 'r', expiresAt: NOW + 11 * MINUTE })).toBe(false)
    expect(await due({ expiresAt: NOW - MINUTE }, NOW + MINUTE)).toBe(false)
    expect(
      await due(
        { refreshToken: 'r', expiresAt: NOW - MINUTE, refreshTokenExpiresAt: NOW - 1 },
        NOW + 2 * MINUTE
      )
    ).toBe(false)
    await rm(path.join(dir, '.credentials.json'))
    expect(await due(null, NOW + 3 * MINUTE)).toBe(false)
  })
})
