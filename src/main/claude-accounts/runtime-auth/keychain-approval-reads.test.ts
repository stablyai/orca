import type * as ChildProcess from 'node:child_process'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  readActiveClaudeKeychainCredentialsStrict,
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
  realpath: async (path: string) => path
}))
vi.mock('../../macos-keychain/write-large-password', () => ({
  writeLargeKeychainPassword: writeLarge
}))

type Prompt = { kill: () => void; answer: (error: Error | null, stdout: string) => void }
const prompts: Prompt[] = []
const dir = '/orca-synthetic-login'
const login = JSON.stringify({ mcpOAuth: { s: { accessToken: 'x'.repeat(6900) } } })

beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  execFile.mockImplementation((_file, _args, _options, answer) => {
    const prompt = { kill: vi.fn(), answer }
    prompts.push(prompt)
    return prompt
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps one Keychain prompt open for all reads after a large write (#80448)', async () => {
  const written = Promise.withResolvers<void>()
  writeLarge.mockReturnValue(written.promise)
  const write = writeActiveClaudeKeychainCredentials(dir, login)
  const duringWrite = readActiveClaudeKeychainCredentialsStrict(dir)
  written.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(prompts).toHaveLength(1)

  const outcomes = Promise.allSettled([duringWrite, readActiveClaudeKeychainCredentialsStrict(dir)])
  await vi.advanceTimersByTimeAsync(10_000)
  expect((await outcomes).map(({ status }) => status)).toEqual(['rejected', 'rejected'])
  expect(prompts).toHaveLength(1)
  expect(prompts[0].kill).not.toHaveBeenCalled()
  prompts[0].answer(null, login)
  await write

  // "Allow" covers one read, so the next one prompts again and must stay open too.
  const afterAllow = expect(readActiveClaudeKeychainCredentialsStrict(dir)).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(10_000)
  await afterAllow
  const late = readActiveClaudeKeychainCredentialsStrict(dir)
  await vi.advanceTimersByTimeAsync(0)
  expect(prompts).toHaveLength(2)
  expect(prompts[1].kill).not.toHaveBeenCalled()
  prompts[1].answer(null, login)
  await expect(late).resolves.toBe(login)
})
