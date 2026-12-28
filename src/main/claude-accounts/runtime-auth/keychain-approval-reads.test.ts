import { PassThrough } from 'node:stream'
import type * as ChildProcess from 'node:child_process'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  claudeKeychainService,
  readActiveClaudeKeychainCredentialsStrict,
  snapshotClaudeKeychainCredentials,
  writeActiveClaudeKeychainCredentials
} from './keychain'

const { execFile, writeLarge } = vi.hoisted(() => ({ execFile: vi.fn(), writeLarge: vi.fn() }))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  execFile
}))
// Reads must reach the Keychain call without real I/O, so fake time stays in step.
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  realpath: async (path: string) => path.replace('-link', '-real')
}))
vi.mock('../../macos-keychain/write-large-password', () => ({
  writeLargeKeychainPassword: writeLarge
}))

const login = JSON.stringify({ mcpOAuth: { s: { accessToken: 'x'.repeat(6900) } } })
const missing = Object.assign(new Error('missing'), { code: 44 })
const denied = Object.assign(new Error('denied'), { code: 51 })
function fakeKeychain(dir: string) {
  const service = claudeKeychainService(dir)
  const prompts: {
    stderr: PassThrough
    answer: (error: Error | null, stdout: string) => void
    killed: boolean
  }[] = []
  const state = { prompts, date: '20200101000000', stored: '' }
  execFile.mockImplementation((_file, args, _options, answer) => {
    if (args[0] !== '-i' && !args.includes(service)) {
      answer(missing, '', '')
    } else if (args[0] !== '-i' && !args.includes('-w')) {
      answer(null, `"mdat"<timedate>=0x00  "${state.date}Z\\000"`, '')
    } else if (state.stored) {
      answer(null, state.stored, '')
    } else {
      const prompt = { answer, killed: false, stderr: new PassThrough() }
      prompts.push(prompt)
      return {
        stdin: new PassThrough(),
        stderr: prompt.stderr,
        kill: () => (prompt.killed = true)
      }
    }
    return { kill: vi.fn() }
  })
  return state
}

beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  writeLarge.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('accepts a late approval on the first snapshot after restart', async () => {
  const dir = '/cold'
  const { prompts } = fakeKeychain(dir)
  const snapshot = snapshotClaudeKeychainCredentials(dir).catch(() => null)
  await vi.advanceTimersByTimeAsync(9000)
  expect(prompts[0].killed).toBe(false)
  prompts[0].answer(null, login)
  expect((await snapshot)?.active).toBe(login)
})

it('shares a single approval between a poll and sign-in', async () => {
  const dir = '/shared'
  const { prompts } = fakeKeychain(dir)
  const poll = readActiveClaudeKeychainCredentialsStrict(dir)
  const snapshot = snapshotClaudeKeychainCredentials(dir)
  await vi.advanceTimersByTimeAsync(0)
  expect(prompts).toHaveLength(1)
  prompts[0].answer(null, login)
  expect(await poll).toBe(login)
  expect((await snapshot).active).toBe(login)
})

it('suppresses polls after silence but lets sign-in try again', async () => {
  const dir = '/silent'
  const { prompts } = fakeKeychain(dir)
  const poll = () => readActiveClaudeKeychainCredentialsStrict(dir).catch(() => 'unavailable')
  const first = poll()
  await vi.advanceTimersByTimeAsync(60_250)
  expect(await first).toBe('unavailable')
  const next = poll()
  await vi.advanceTimersByTimeAsync(0)
  expect(prompts).toHaveLength(1)
  expect(await next).toBe('unavailable')
  const snapshot = snapshotClaudeKeychainCredentials(dir)
  await vi.advanceTimersByTimeAsync(0)
  prompts[1].answer(null, login)
  expect((await snapshot).active).toBe(login)
})

it('rechecks an item rotated while a shared prompt was open', async () => {
  const dir = '/rotation'
  const state = fakeKeychain(dir)
  const poll = readActiveClaudeKeychainCredentialsStrict(dir).catch(() => null)
  await vi.advanceTimersByTimeAsync(3250)
  await poll
  state.date = '20260101000002'
  const snapshot = snapshotClaudeKeychainCredentials(dir)
  await vi.advanceTimersByTimeAsync(0)
  expect(state.prompts).toHaveLength(1)
  state.stored = '{"rotated":true}'
  state.prompts[0].answer(null, login)
  expect((await snapshot).active).toBe('{"rotated":true}')
})

it('keeps the renewal process alive for a sign-in after the poll leaves', async () => {
  const dir = '/profile-link'
  const { prompts } = fakeKeychain('/profile-real')
  const poll = readActiveClaudeKeychainCredentialsStrict(dir, true).catch(() => 'unavailable')
  await vi.advanceTimersByTimeAsync(0)
  prompts[0].stderr.write(
    'find-generic-password: returned -25300\nunknown command "orca-keychain-lookup-complete"\n'
  )
  await vi.advanceTimersByTimeAsync(3250)
  expect(await poll).toBe('unavailable')
  expect(prompts[0].killed).toBe(false)
  const snapshot = snapshotClaudeKeychainCredentials(dir)
  await vi.advanceTimersByTimeAsync(0)
  expect(prompts).toHaveLength(1)
  prompts[0].answer(null, login)
  expect([...(await snapshot).entries]).toEqual([['/profile-real', login]])
})

it('keeps a successful large write when verification is denied', async () => {
  const dir = '/written'
  const { prompts } = fakeKeychain(dir)
  const write = writeActiveClaudeKeychainCredentials(dir, login)
  await vi.advanceTimersByTimeAsync(0)
  prompts[0].answer(denied, '')
  await expect(write).resolves.toBeUndefined()
})
