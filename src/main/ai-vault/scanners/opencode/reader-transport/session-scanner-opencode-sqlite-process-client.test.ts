import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import { createOpenCodeSqliteProcessClient } from './session-scanner-opencode-sqlite-process-client'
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

describe('OpenCode SQLite conversation export', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(spawnProcess).mockReset()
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
})
