import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import { WSL_CHANNEL_CLOSE_GRACE_MS } from '../../../../wsl/execution/wsl-command-channel'
import { readConversationTranscript } from '../../../conversation-transcript-reader'
import { createOpenCodeSqliteProcessClient } from './session-scanner-opencode-sqlite-process-client'
import {
  closeOpenCodeWslReaders,
  configureOpenCodeWslReaders,
  existingOpenCodeWslClient,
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

  it('does not dispose active WSL readers for other distros when a conversation read passes a subset', async () => {
    vi.useRealTimers()
    const root = await mkdtemp(join(tmpdir(), 'orca-wsl-subset-ref-'))
    const debianLauncher = mockSpawnedLauncher()
    try {
      configureOpenCodeWslReaders([
        { distro: 'Debian', executable: 'node', readerPath: '/debian-reader.cjs' }
      ])
      const debianClient = await openCodeWslClient('Debian', '/db')
      void debianClient.list({ dbPaths: ['/db'], limit: 1, issues: [] }).catch(() => {})
      await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledTimes(1))

      const sessionId = '12345678-1234-4234-8234-123456789abf'
      const filePath = join(root, `${sessionId}.jsonl`)
      await writeFile(filePath, `${JSON.stringify({ role: 'user', content: 'subset check' })}\n`)
      const page = await readConversationTranscript({
        id: sessionId,
        source: { kind: 'transcript', agent: 'cursor', sessionId, filePath },
        request: { reference: `orca-conversation://reference/${sessionId}?host=local` },
        wslOpenCodeReaders: [
          { distro: 'Ubuntu', executable: 'node', readerPath: '/ubuntu-reader.cjs' }
        ]
      })
      expect(page.messages.map((message) => message.text)).toEqual(['subset check'])
      expect(existingOpenCodeWslClient('Debian')).toBe(debianClient)
      expect(debianLauncher.stdin.writableEnded).toBe(false)
      expect(debianLauncher.kill).not.toHaveBeenCalled()
    } finally {
      debianLauncher.exitCode = 0
      debianLauncher.emit('exit', 0, null)
      await closeOpenCodeWslReaders()
      await rm(root, { recursive: true, force: true })
    }
  })
})
