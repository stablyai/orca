import type * as ChildProcess from 'node:child_process'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  claudeKeychainService,
  readActiveClaudeKeychainCredentialsStrict,
  snapshotClaudeKeychainCredentials
} from './keychain'
import { writeActiveClaudeKeychainCredentials } from './keychain-mutations'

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

it('re-auth snapshots the current login while an older Keychain prompt is still open', async () => {
  const config = `${dir}-snapshot`
  const service = claudeKeychainService(config)
  const rotated = JSON.stringify({ claudeAiOauth: { accessToken: 'rotated' } })
  let stored = login
  let holdPrompt = false
  let answerOldPrompt = (): void => {}
  execFile.mockImplementation((_file, args, _options, answer) => {
    if (!args.includes(service)) {
      answer(Object.assign(new Error('missing'), { code: 44 }), '', '')
    } else if (holdPrompt) {
      const old = stored
      answerOldPrompt = () => answer(null, old, '')
    } else {
      answer(null, stored, '')
    }
    return { kill: vi.fn() }
  })
  writeLarge.mockResolvedValue(undefined)
  await writeActiveClaudeKeychainCredentials(config, login)

  holdPrompt = true
  const poll = expect(readActiveClaudeKeychainCredentialsStrict(config)).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(3_250)
  await poll

  holdPrompt = false
  stored = rotated
  const snapshot = snapshotClaudeKeychainCredentials(config)
  await vi.advanceTimersByTimeAsync(0)
  answerOldPrompt()
  expect((await snapshot).active).toBe(rotated)
})
