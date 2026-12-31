import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { transferStagedClaudeCredentials } from '../sign-in/claude-reauth-credentials'
import { signInReason } from '../../telemetry/sign-in-failure'
import { PassThrough } from 'node:stream'
import type * as ChildProcess from 'node:child_process'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  claudeKeychainService,
  readActiveClaudeKeychainCredentialsStrict,
  snapshotClaudeKeychainCredentials
} from './keychain'
import { writeActiveClaudeKeychainCredentials } from './keychain-mutations'
import { waitForClaudeKeychainRead } from './keychain-approval-reads'

const pollKeychain = (dir: string, renewalDir?: string) =>
  waitForClaudeKeychainRead((signal) =>
    readActiveClaudeKeychainCredentialsStrict(dir, signal, renewalDir)
  )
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
const denied: Error = Object.assign(new Error('denied'), { code: 51 })
function fakeKeychain(dir: string) {
  const service = claudeKeychainService(dir)
  const prompts: {
    stderr: PassThrough
    answer: (error: Error | null, stdout: string) => void
    killed: boolean
  }[] = []
  const items = new Map<string, string>()
  const state = {
    prompts,
    items,
    refused: '',
    refusal: denied,
    date: '20200101000000',
    stored: ''
  }
  execFile.mockImplementation((_file, args, _options, answer) => {
    const target = args[args.indexOf('-s') + 1]
    if (args[0] === 'delete-generic-password') {
      answer(items.delete(target) ? null : missing, '', '')
    } else if (args[0] !== '-i' && target !== service && !items.has(target)) {
      answer(missing, '', '')
    } else if (args[0] !== '-i' && !args.includes('-w')) {
      answer(null, `"mdat"<timedate>=0x00  "${state.date}Z\\000"`, '')
    } else if (items.has(target)) {
      answer(target === state.refused ? state.refusal : null, items.get(target), '')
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
  writeLarge.mockReset().mockResolvedValue(undefined)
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
  const poll = pollKeychain(dir)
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
  const poll = () => pollKeychain(dir).catch(() => 'unavailable')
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
  const poll = pollKeychain(dir).catch(() => null)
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
  const poll = pollKeychain(dir, '/profile-real').catch(() => 'unavailable')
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

const fresh = JSON.stringify({ claudeAiOauth: { accessToken: 'new' } })

it('ends pending Keychain reads on exit but lets a login write finish', async () => {
  const before = process.listeners('exit')
  const { prompts, items } = fakeKeychain('/exit-read')
  const read = pollKeychain('/exit-read')
  const batch = pollKeychain('/exit-link', '/exit-real')
  await vi.advanceTimersByTimeAsync(0)
  const write = writeActiveClaudeKeychainCredentials('/exit-write', fresh)
  await vi.advanceTimersByTimeAsync(0)
  for (const listener of process.listeners('exit')) {
    if (!before.includes(listener)) {
      listener(0)
    }
  }
  items.set(claudeKeychainService('/exit-write'), fresh)
  prompts[0].answer(null, fresh)
  prompts[1].answer(null, fresh)
  prompts[2].answer(null, '')
  await Promise.all([read, batch, write])
  expect(prompts.map((prompt) => prompt.killed)).toEqual([true, true, false])
  expect(process.listeners('exit')).toEqual(before)
})

it('restores the other spelling after a successful create and denied verification', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-rollback-'))
  const folder = (name: string) => ({ configDir: join(root, name), readPath: join(root, name) })
  const staging = folder('staging')
  const target = folder('saved-link')
  const alias = claudeKeychainService(folder('saved-real').configDir)
  const primary = claudeKeychainService(target.configDir)
  const state = fakeKeychain(staging.configDir)
  const { items } = state
  state.refused = primary
  items.set(claudeKeychainService(staging.configDir), fresh)
  items.set(alias, login)
  writeLarge.mockImplementation(async (service: string, _account: string, value: string) => {
    items.set(service, value)
  })
  try {
    const rollback = await transferStagedClaudeCredentials(staging, target, null, true)
    await rollback()
    expect(items.has(primary)).toBe(false)
    expect(items.get(alias)).toBe(login)
    const staged = claudeKeychainService(staging.configDir)
    const unanswered = Object.assign(new Error('unanswered'), { code: 'ETIMEDOUT' })
    for (const [refused, message] of [
      [staged, null],
      [alias, 'Could not read the existing macOS Keychain login before updating it.']
    ] as const) {
      state.refused = refused
      for (const [refusal, reason] of [
        [denied, 'keychain_refused'],
        [unanswered, 'keychain_timeout']
      ] as const) {
        state.refusal = refusal
        const failure = await transferStagedClaudeCredentials(staging, target, null, true).catch(
          (error: unknown) => error
        )
        if (message) {
          expect(failure).toMatchObject({ message })
        } else {
          expect(failure).toBe(refusal)
        }
        expect(signInReason(failure)).toBe(reason)
        expect(items.has(primary)).toBe(false)
        expect(items.get(alias)).toBe(login)
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps an MCP renewal during the other spelling’s prompt', async () => {
  const dir = join(tmpdir(), 'another-link')
  const state = fakeKeychain(join(tmpdir(), 'another-real'))
  const primary = claudeKeychainService(dir)
  state.items.set(primary, login)
  const snapshot = snapshotClaudeKeychainCredentials(dir)
  await vi.advanceTimersByTimeAsync(5000)
  const renewed = '{"mcpOAuth":{"s":{"accessToken":"renewed"}}}'
  state.items.set(primary, renewed)
  state.date = '20260101000005'
  state.prompts[0].answer(null, fresh)
  state.stored = fresh
  expect((await snapshot).active).toBe(renewed)
})

it('keeps an MCP renewal during verification but no other, older or cut-off login', async () => {
  const dir = '/renewed'
  const { prompts } = fakeKeychain(dir)
  const verify = async (stored: string) => {
    const write = writeActiveClaudeKeychainCredentials(dir, fresh).catch(() => 'rejected')
    await vi.advanceTimersByTimeAsync(0)
    prompts.at(-1)?.answer(null, '')
    await vi.advanceTimersByTimeAsync(0)
    prompts.at(-1)?.answer(null, stored)
    return write
  }
  const renewed = JSON.stringify({ ...JSON.parse(fresh), ...JSON.parse(login) })
  expect(await verify(renewed)).toBeUndefined()
  expect(await verify(renewed.slice(0, -1))).toBe('rejected')
  expect(await verify(fresh.replace('new', 'old'))).toBe('rejected')
})

it('keeps a successful small write when verification goes unanswered', async () => {
  const dir = '/small'
  const { prompts } = fakeKeychain(dir)
  const write = writeActiveClaudeKeychainCredentials(dir, fresh).catch(() => 'failed')
  await vi.advanceTimersByTimeAsync(0)
  prompts[0].answer(null, '')
  await vi.advanceTimersByTimeAsync(60_250)
  expect(await write).toBeUndefined()
})
