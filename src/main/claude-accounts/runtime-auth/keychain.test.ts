import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { transferStagedClaudeCredentials } from '../sign-in/claude-reauth-credentials'
import {
  deleteActiveClaudeKeychainCredentials,
  readActiveClaudeKeychainCredentialsStrict,
  writeActiveClaudeKeychainCredentials
} from './keychain'
import { waitForSharedKeychainRead } from '../../macos-keychain/generic-password'

const pollKeychain = (dir: string, batch = false) =>
  waitForSharedKeychainRead((signal) =>
    readActiveClaudeKeychainCredentialsStrict(dir, signal, batch)
  )
const keychainTest = it.runIf(
  process.platform === 'darwin' && process.env.ORCA_TEST_TEMP_KEYCHAIN === '1'
)

keychainTest(
  'round-trips a large Claude login through the same Keychain item across re-auth and rollback',
  async () => {
    const dir = `/tmp/orca-${randomUUID()}`
    const account = `orca-${randomUUID()}`
    const login = (token: string) =>
      JSON.stringify({
        claudeAiOauth: { accessToken: token },
        mcpOAuth: { s: { token: 'x'.repeat(6900) } }
      })
    const old = login('old')
    const fresh = login('new')
    vi.stubEnv('USER', account)
    try {
      const small = JSON.stringify({ claudeAiOauth: { accessToken: 'short' } })
      for (const value of [small, fresh, small, null, old, fresh, old, small]) {
        await (value
          ? writeActiveClaudeKeychainCredentials(dir, value)
          : deleteActiveClaudeKeychainCredentials(dir))
        expect(await pollKeychain(dir)).toBe(value)
      }
    } finally {
      await deleteActiveClaudeKeychainCredentials(dir).finally(() => vi.unstubAllEnvs())
    }
  }
)

keychainTest(
  'reauth migrates a home alias’s MCP token and rollback restores its exact location',
  async () => {
    const folder = (id: string) => {
      const dir = join(homedir(), id)
      return { configDir: dir, readPath: dir }
    }
    const id = randomUUID()
    const alias = `$HOME/${id}`
    const target = folder(id)
    const staging = folder(randomUUID())
    const mcpOAuth = { integration: { token: 'x'.repeat(6900) } }
    const original = JSON.stringify({ claudeAiOauth: { accessToken: 'old' }, mcpOAuth })
    const fresh = JSON.stringify({ claudeAiOauth: { accessToken: 'new' } })
    await writeActiveClaudeKeychainCredentials(alias, original)
    await writeActiveClaudeKeychainCredentials(staging.configDir, fresh)
    const rollback = await transferStagedClaudeCredentials(staging, target, null, true)
    expect(await pollKeychain(target.configDir)).toBe(
      JSON.stringify({ claudeAiOauth: { accessToken: 'new' }, mcpOAuth })
    )
    expect(await pollKeychain(alias)).toBeNull()
    await rollback()
    expect(await pollKeychain(target.configDir)).toBeNull()
    expect(await pollKeychain(alias)).toBe(original)
  }
)
