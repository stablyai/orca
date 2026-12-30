// #78134 guarded against simultaneous stops exhausting the filesystem pool. Include unsupervised Windows chats.
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import * as oauth from '../../rate-limits/providers/claude/claude-oauth-credentials'
import { EventEmitter } from 'node:events'
import fs, { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loginSaveResults } from '../../telemetry/claude-login-save'
import { checkClaudeLogin } from './claude-login-renewal-due'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import type { ProviderChild } from '../../provider-process/provider-child'
import * as supervisor from '../../provider-process/provider-process-supervisor'
import { bindClaudeRefreshWait } from './claude-refresh-lock'

let cwd: string
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'claude-stops-'))
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  loginSaveResults.length = 0
  await rm(cwd, { recursive: true, force: true })
})

function chat(dir = cwd, answered = true) {
  const stdout = new PassThrough()
  if (answered) {
    stdout.write('ready')
    stdout.read()
  }
  const child: ProviderChild = Object.assign(new EventEmitter(), {
    pid: 100,
    connected: false,
    killed: false,
    exitCode: null,
    signalCode: null,
    kill: () => false,
    stdout,
    stdin: new PassThrough(),
    stderr: new PassThrough()
  })
  bindClaudeRefreshWait(
    child,
    supervisor.createProviderSpawnSpec(
      { command: 'claude', args: [], cwd },
      { CLAUDE_CONFIG_DIR: dir },
      'win32',
      { waitForClaudeRefresh: true }
    )
  )
  return { stdout, close: (interrupt?: () => void) => child.waitForClaudeRefresh!(interrupt) }
}

it('checks one folder once when a workspace closes many idle Claude chats', async () => {
  const io = countIo()
  try {
    await expectIoAtScale(
      (size) => Array.from({ length: size }, () => chat()),
      async (children) => {
        await Promise.all(children.map((child) => child.close()))
      },
      { io, n: 5, ceiling: { fs: 1, rpc: 0, sql: 0 } }
    )
  } finally {
    io.restore()
  }
})

it('releases a healthy account while another folder is stuck and bounds idle closes there', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const stuck = Promise.withResolvers<never>()
  vi.spyOn(fs, 'lstat').mockRejectedValue({ code: 'ENOENT' }).mockReturnValueOnce(stuck.promise)
  const order: string[] = []
  const close = async (dir: string) => {
    await chat(dir).close(() => {})
    order.push(dir)
  }
  const healthy = join(cwd, 'other')
  const first = close(cwd)
  await vi.advanceTimersByTimeAsync(0)
  const second = close(healthy)
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual([healthy])
    await vi.advanceTimersByTimeAsync(1000)
    expect(order).toEqual([healthy, cwd])
  } finally {
    stuck.reject({ code: 'ENOENT' })
    await vi.advanceTimersByTimeAsync(1000)
    await Promise.all([first, second])
  }
})

const store = (expiresAt: number) =>
  writeFile(
    join(cwd, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt } })
  )

it('releases a startup close when Claude speaks between two free lock observations', async () => {
  await store(1_600_000_000_000)
  const { stdout, close } = chat(cwd, false)
  const interrupted = Promise.withResolvers<void>()
  const closing = close(interrupted.resolve)
  await interrupted.promise
  stdout.write('ready')
  stdout.read()
  await vi.waitFor(() => expect(loginSaveResults).toHaveLength(1))
  await closing
})

it('observes an increased expiry even when the earlier login was cached as valid', async () => {
  const expiry = 4_102_444_800_000
  await store(expiry)
  await checkClaudeLogin({ CLAUDE_CONFIG_DIR: cwd })
  const lock = join(cwd, '.oauth_refresh.lock')
  await writeFile(lock, '')
  await writeFile(`${lock}.owner`, JSON.stringify({ pid: 100 }))
  const interrupted = Promise.withResolvers<void>()
  const closing = chat().close(interrupted.resolve)
  await interrupted.promise
  await store(expiry + 3_600_000)
  await rm(lock)
  await closing
  await vi.waitFor(() => expect(loginSaveResults[0]?.outcome).toBe('saved'))
})

it('holds the renewing account behind nine idle folders closed together', async () => {
  const lock = join(cwd, '.oauth_refresh.lock')
  await writeFile(lock, '')
  await writeFile(`${lock}.owner`, JSON.stringify({ pid: 100 }))
  const idle = Array.from({ length: 9 }, (_, i) => chat(join(cwd, String(i))).close(() => {}))
  const interrupted = Promise.withResolvers<void>()
  const closing = chat().close(interrupted.resolve)
  try {
    await Promise.all(idle)
    expect(await Promise.race([interrupted.promise.then(() => 'held'), closing])).toBe('held')
  } finally {
    await rm(lock)
    await closing
  }
  await vi.waitFor(() => expect(loginSaveResults).toHaveLength(1))
})

it.each([10, 100])('bounds pending work and shares one renewal across %i closes', async (size) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const acquire = vi.spyOn(PrioritySemaphore.prototype, 'acquire')
  const stuck = Promise.withResolvers<never>()
  const stat = vi.spyOn(fs, 'lstat').mockReturnValue(stuck.promise)
  const folders = Array.from({ length: size }, (_, i) => join(cwd, String(i)))
  const close = (dir: string, answered = true) => chat(dir, answered).close(() => {})
  const burst = Promise.all(folders.map((dir) => close(dir)))
  await vi.advanceTimersByTimeAsync(1000)
  await burst
  const pending = () =>
    Math.max(
      ...acquire.mock.contexts.map((pool) =>
        pool instanceof PrioritySemaphore ? pool.pendingCount : -1
      )
    )
  try {
    expect.soft(pending()).toBe(0)
  } finally {
    stat.mockRejectedValue({ code: 'ENOENT' })
    const retry = close(folders[0])
    await vi.advanceTimersByTimeAsync(0)
    stuck.reject({ code: 'ENOENT' })
    await vi.advanceTimersByTimeAsync(100)
    await retry
  }

  const read = vi.spyOn(oauth, 'readClaudeOAuthCredentials')
  const cold = Promise.withResolvers<never>()
  const login = {
    token: null,
    hasRefreshableCredentials: true,
    source: 'credentials-file' as const,
    accessTokenExpiresAt: Date.now() + 3600000
  }
  read.mockResolvedValueOnce(login).mockReturnValue(cold.promise)
  await checkClaudeLogin({ CLAUDE_CONFIG_DIR: cwd })
  const startup = Promise.all(folders.map((dir) => close(dir, false)))
  let warm = false
  void close(cwd, false)?.then(() => {
    warm = true
  })
  await vi.advanceTimersByTimeAsync(0)
  try {
    expect(warm).toBe(true)
    expect.soft(read).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1000)
    await startup
    expect.soft(pending()).toBe(0)
  } finally {
    cold.reject(new Error('unavailable'))
    await vi.advanceTimersByTimeAsync(1000)
  }

  read
    .mockClear()
    .mockResolvedValueOnce(login)
    .mockResolvedValue({ ...login, accessTokenExpiresAt: login.accessTokenExpiresAt + 3600000 })
  stat.mockRejectedValue({ code: 'EACCES' })
  const held = Promise.all(folders.map(() => close(folders[0])))
  await vi.advanceTimersByTimeAsync(0)
  stat.mockRejectedValue({ code: 'ENOENT' })
  await vi.advanceTimersByTimeAsync(100)
  await held
  expect(read).toHaveBeenCalledTimes(2)
  expect(loginSaveResults).toHaveLength(Math.min(size, 64))
  expect(loginSaveResults.every(({ outcome }) => outcome === 'saved')).toBe(true)
})

it('keeps a lookup slot for a renewal after two closes in the same stalled folder', async () => {
  const lock = join(cwd, '.oauth_refresh.lock')
  await writeFile(lock, '')
  await writeFile(`${lock}.owner`, JSON.stringify({ pid: 100 }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const stalled = Promise.withResolvers<never>()
  const stat = vi.spyOn(fs, 'lstat').mockReturnValue(stalled.promise)
  for (let i = 0; i < 2; i++) {
    const closed = chat(join(cwd, 'stalled')).close(() => {})
    await vi.advanceTimersByTimeAsync(1000)
    await closed
  }
  stat.mockRestore()
  vi.useRealTimers()
  const interrupted = Promise.withResolvers<void>()
  const closing = chat().close(interrupted.resolve)
  try {
    expect(await Promise.race([interrupted.promise.then(() => 'held'), closing])).toBe('held')
  } finally {
    stalled.reject({ code: 'ENOENT' })
    await rm(lock)
    await closing
  }
  await vi.waitFor(() => expect(loginSaveResults).toHaveLength(1))
})

it('lets a direct chat save its renewal on interrupt before closing its input', async () => {
  const { openClaudeStreamJsonConnection } =
    await import('../../claude/claude-stream-json-connection')
  // The contracts job has no native provider supervisor.
  const createSpec = supervisor.createProviderSpawnSpec
  vi.spyOn(supervisor, 'createProviderSpawnSpec').mockImplementationOnce(
    (launch, env, platform, options) =>
      createSpec(launch, env, platform, { ...options, scriptOwner: true })
  )
  const cli = join(cwd, 'renew.js')
  await writeFile(
    cli,
    `
    const fs = require('node:fs')
    const lock = '.oauth_refresh.lock'
    fs.writeFileSync(lock, '')
    fs.writeFileSync(lock + '.owner', JSON.stringify({ pid: process.pid }))
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { request_id, request } = JSON.parse(line)
      if (request?.subtype === 'interrupt') {
        fs.writeFileSync('saved', 'renewed')
        fs.unlinkSync(lock)
      }
      console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: {} } }))
    })
  `
  )
  const connection = await openClaudeStreamJsonConnection({
    cwd,
    relayChatKey: 'login-save',
    pathToClaudeCodeExecutable: process.execPath,
    prefixArgs: [cli],
    env: { CLAUDE_CONFIG_DIR: cwd, HOME: cwd },
    options: {}
  })
  try {
    await connection.initializationResult()
  } finally {
    await connection.close()
  }
  expect(await fs.readFile(join(cwd, 'saved'), 'utf8')).toBe('renewed')
})
