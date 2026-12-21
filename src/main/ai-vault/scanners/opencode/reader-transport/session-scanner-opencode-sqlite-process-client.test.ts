import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import { WSL_CHANNEL_CLOSE_GRACE_MS } from '../../../../wsl/execution/wsl-command-channel'
import { createOpenCodeSqliteProcessClient } from './session-scanner-opencode-sqlite-process-client'
import {
  closeOpenCodeWslReaders,
  configureOpenCodeWslReaders,
  openCodeWslClient
} from './session-scanner-opencode-wsl-client'

vi.mock('@orca/process-host', () => ({ spawnProcess: vi.fn() }))
vi.mock('../../../../wsl/execution/wsl-executable-path', () => ({
  resolveWslExecutablePathAsync: async () => 'wsl.exe'
}))
vi.mock('../../../../wsl/execution/wsl-interop-spawn-directory', () => ({
  resolveWslInteropSpawnCwdAsync: async () => undefined
}))
vi.mock('../../../../native-chat/transcript-filesystem/wsl-transcript-running-admission', () => ({
  admitWslTranscriptPath: async () => {}
}))

type FakeLauncher = EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kill: ReturnType<typeof vi.fn>
  unref: () => void
}

function mockSpawnedLauncher(): FakeLauncher {
  const launcher: FakeLauncher = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
    unref: () => {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the transport only touches the stdio streams, exit state, kill, unref and events the fake provides.
  vi.mocked(spawnProcess).mockReturnValue(launcher as unknown as ChildProcessWithoutNullStreams)
  return launcher
}

async function spawnThenRetire(): Promise<FakeLauncher> {
  const launcher = mockSpawnedLauncher()
  const client = createOpenCodeSqliteProcessClient({ executable: 'wsl.exe', args: [] })
  const listed = client.list({ dbPaths: ['/db'], limit: 1, issues: [] })
  await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalled())
  client.dispose()
  await listed
  return launcher
}

async function startWslReaderThenClose(distro: string) {
  const launcher = mockSpawnedLauncher()
  configureOpenCodeWslReaders([{ distro, executable: 'node', readerPath: '/r.cjs' }])
  const client = await openCodeWslClient(distro, '/db')
  void client.list({ dbPaths: ['/db'], limit: 1, issues: [] }).catch(() => {})
  await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalled())
  let closed = false
  const closing = closeOpenCodeWslReaders().then(() => {
    closed = true
  })
  return { launcher, closing, isClosed: () => closed }
}

describe('OpenCode SQLite process teardown', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(spawnProcess).mockReset()
  })

  it('lets the launcher exit on stdin EOF instead of killing it', async () => {
    const launcher = await spawnThenRetire()

    expect(launcher.stdin.writableEnded).toBe(true)
    expect(launcher.kill).not.toHaveBeenCalled()
    launcher.exitCode = 0
    launcher.emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(WSL_CHANNEL_CLOSE_GRACE_MS)
    expect(launcher.kill).not.toHaveBeenCalled()
  })

  it('reassembles a Markdown response split across SQLite process frames', async () => {
    vi.useRealTimers()
    const launcher = mockSpawnedLauncher()
    const client = createOpenCodeSqliteProcessClient({ executable: 'wsl.exe', args: [] })
    launcher.stdin.once('data', (bytes: Buffer) => {
      const { id } = JSON.parse(bytes.toString())
      launcher.stdout.write(`${JSON.stringify({ id, ok: true, markdownChunk: 'first\n\n' })}\n`)
      launcher.stdout.write(`${JSON.stringify({ id, ok: true, value: '    last  ' })}\n`)
    })
    try {
      expect(await client.conversationMarkdown({ dbPath: '/db', sessionId: 'chat' })).toBe(
        'first\n\n    last  '
      )
    } finally {
      client.dispose()
    }
  })

  it('serves a history read while a Devin export occupies a worker, then retires only the export', async () => {
    const exportProcess = mockSpawnedLauncher()
    const client = createOpenCodeSqliteProcessClient({
      executable: 'wsl.exe',
      args: [],
      requestTimeoutMs: 1_000
    })
    const pending = expect(
      client.conversationMarkdown({ dbPath: '/devin.db', sessionId: 'large', agent: 'devin' })
    ).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(0)
    const preview = mockSpawnedLauncher()
    preview.stdin.on('data', (bytes: Buffer) => {
      const { id } = JSON.parse(bytes.toString())
      preview.stdout.write(`${JSON.stringify({ id, ok: true, value: { messageCount: 1 } })}\n`)
    })
    const read = () =>
      client.readNativeChat({ kind: 'native-signal', dbPath: '/db', sessionId: 'other' })
    try {
      await expect(read()).resolves.toEqual({ messageCount: 1 })
      await vi.advanceTimersByTimeAsync(1000)
      await pending
      expect(exportProcess.stdin.writableEnded).toBe(true)
      expect(preview.stdin.writableEnded).toBe(false)
      await expect(read()).resolves.toEqual({ messageCount: 1 })
    } finally {
      client.dispose()
      for (const launcher of [exportProcess, preview]) {
        launcher.exitCode = 0
        launcher.emit('exit', 0, null)
      }
    }
  })

  it('kills a launcher that outlives the EOF grace', async () => {
    const launcher = await spawnThenRetire()

    await vi.advanceTimersByTimeAsync(WSL_CHANNEL_CLOSE_GRACE_MS)
    expect(launcher.kill).toHaveBeenCalledWith('SIGKILL')
  })

  it('holds service shutdown until each live WSL reader has exited', async () => {
    const { launcher, closing, isClosed } = await startWslReaderThenClose('Ubuntu')

    await vi.advanceTimersByTimeAsync(0)
    expect(launcher.stdin.writableEnded).toBe(true)
    expect(isClosed()).toBe(false)
    launcher.exitCode = 0
    launcher.emit('exit', 0, null)
    await closing
    expect(launcher.kill).not.toHaveBeenCalled()
  })

  it('stops holding service shutdown once a hung reader has been killed at the grace', async () => {
    const { launcher, closing, isClosed } = await startWslReaderThenClose('Debian')

    await vi.advanceTimersByTimeAsync(WSL_CHANNEL_CLOSE_GRACE_MS - 1)
    expect(isClosed()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await closing
    expect(launcher.kill).toHaveBeenCalledWith('SIGKILL')
  })
})
