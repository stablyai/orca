import { afterEach, expect, it, vi } from 'vitest'
import { writeActiveClaudeKeychainCredentials, decodeKeychainPasswordText } from './keychain'

const calls: { args: string[][]; stdins: string[] } = { args: [], stdins: [] }
let storedHex: string | null = null

vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => (storedHex ? decodeKeychainPasswordText(storedHex) : null),
  execSecurityCommand: async (args: string[], connect?: (c: unknown) => void) => {
    calls.args.push(args)
    if (args[0] === '-i') {
      const stdin = {
        on: () => {},
        end: (data: string) => {
          calls.stdins.push(data)
          const hex = data.match(/-X ([0-9a-fA-F]+)/)?.[1]
          if (hex) {
            storedHex = hex
          }
        }
      }
      connect?.({ stdin })
      if ((calls.stdins.at(-1) ?? '').length > 4096) {
        throw new Error('overflowed the security -i line buffer')
      }
    } else if (args[0] === 'add-generic-password') {
      storedHex = args[args.indexOf('-X') + 1]
    }
    return { stdout: '', stderr: '' }
  }
}))

const bigPayload = JSON.stringify({
  oauthAccount: { emailAddress: 'user@example.test' },
  mcpOAuth: {
    'https://mcp.example.test': {
      accessToken: 'a'.repeat(3000),
      refreshToken: 'b'.repeat(2000),
      expiresAt: '2026-01-01T00:00:00.000Z'
    }
  }
})

afterEach(() => {
  calls.args = []
  calls.stdins = []
  storedHex = null
})

it('writes oversized credentials through the argv -X path with the payload verbatim', async () => {
  await writeActiveClaudeKeychainCredentials('/tmp/claude-profile-oversized', bigPayload)
  const argvWrite = calls.args.find((a) => a[0] === 'add-generic-password')
  expect(argvWrite, 'expected an argv add-generic-password write').toBeDefined()
  const hex = argvWrite![argvWrite!.indexOf('-X') + 1]
  expect(Buffer.from(hex, 'hex').toString('utf8')).toBe(bigPayload)
})

it('keeps the interactive stdin path for payloads that fit the security -i buffer', async () => {
  const small = JSON.stringify({ accessToken: 't'.repeat(200) })
  await writeActiveClaudeKeychainCredentials('/tmp/claude-profile-small', small)
  expect(calls.args.filter((a) => a[0] === '-i')).toHaveLength(1)
  expect(calls.stdins).toHaveLength(1)
  expect(calls.stdins[0]).toContain('add-generic-password')
  expect(calls.args.some((a) => a[0] === 'add-generic-password')).toBe(false)
})
