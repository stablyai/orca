// #78134 guarded against simultaneous stops exhausting the filesystem pool. Include unsupervised Windows chats.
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
import { createProviderSpawnSpec } from '../../provider-process/provider-process-supervisor'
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
    createProviderSpawnSpec(
      { command: 'claude', args: [], cwd },
      { CLAUDE_CODE_ENTRYPOINT: 'orca', CLAUDE_CONFIG_DIR: dir },
      'win32'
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
