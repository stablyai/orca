import { randomUUID } from 'node:crypto'
import { it, expect, vi } from 'vitest'
import {
  deleteActiveClaudeKeychainCredentials,
  readActiveClaudeKeychainCredentialsStrict,
  writeActiveClaudeKeychainCredentials
} from './keychain'

it.runIf(process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true')(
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
        expect(await readActiveClaudeKeychainCredentialsStrict(dir)).toBe(value)
      }
    } finally {
      await deleteActiveClaudeKeychainCredentials(dir).finally(() => vi.unstubAllEnvs())
    }
  }
)
