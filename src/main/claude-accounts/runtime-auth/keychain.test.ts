import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { claudeKeychainService, writeActiveClaudeKeychainCredentials } from './keychain'

const { execSecurityCommand, readKeychainPassword } = vi.hoisted(() => ({
  execSecurityCommand: vi.fn(),
  readKeychainPassword: vi.fn()
}))

vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  execSecurityCommand,
  readKeychainPassword
}))

const configDir = '/tmp/claude-profile-keychain-test'
const service = claudeKeychainService(configDir)

const withDarwinPlatform = async (run: () => Promise<void>) => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  try {
    await run()
  } finally {
    if (descriptor) {
      Object.defineProperty(process, 'platform', descriptor)
    }
  }
}

beforeEach(() => {
  execSecurityCommand.mockReset()
  readKeychainPassword.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('keeps credentials that fit on the interactive security -i line', async () => {
  await withDarwinPlatform(async () => {
    const payload = JSON.stringify({ accessToken: 'abc', refreshToken: 'def', mcpOAuth: {} })
    execSecurityCommand.mockImplementation((args: unknown, connect?: (child: unknown) => void) => {
      expect(args).toEqual(['-i'])
      connect?.({ stdin: { on: vi.fn(), end: vi.fn() }, stderr: null })
      return Promise.resolve({ stdout: '', stderr: '' })
    })
    readKeychainPassword.mockResolvedValue(payload)

    await writeActiveClaudeKeychainCredentials(configDir, payload)

    expect(execSecurityCommand).toHaveBeenCalledTimes(1)
    expect(readKeychainPassword).toHaveBeenCalledWith(
      service,
      expect.stringMatching(/^[a-zA-Z0-9._-]+$/)
    )
  })
})

it('writes oversized credentials through one non-interactive command, still as hex', async () => {
  await withDarwinPlatform(async () => {
    const payload = JSON.stringify({ accessToken: 'a'.repeat(2400) })
    execSecurityCommand.mockImplementation((args: string[]) => {
      expect(args[0]).toBe('add-generic-password')
      expect(args).toContain('-U')
      expect(args).not.toContain('-i')
      expect(Buffer.from(args.at(-1)!, 'hex').toString('utf8')).toBe(payload)
      expect(args.join(' ')).not.toContain(payload)
      return Promise.resolve({ stdout: '', stderr: '' })
    })
    readKeychainPassword.mockResolvedValue(payload)

    await writeActiveClaudeKeychainCredentials(configDir, payload)

    expect(execSecurityCommand).toHaveBeenCalledTimes(1)
    expect(readKeychainPassword).toHaveBeenCalledWith(
      service,
      expect.stringMatching(/^[a-zA-Z0-9._-]+$/)
    )
  })
})
