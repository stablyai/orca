import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as ChildProcessModule from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import {
  childProcessHasExited,
  processGroupExists
} from '@orca/process-host/process-tree-termination'
import { wrapRemoteCommandForPosixShell } from '../../ssh/remote-exec/ssh-posix-command-wrapper'
import { getSshConnectionManager } from '../../ssh/targets/ssh-target-registry'
import { runAutomationPrecheck } from './precheck-runner'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})

vi.mock('../../ssh/targets/ssh-target-registry', () => ({ getSshConnectionManager: vi.fn() }))

const { spawn: realSpawn } = await vi.importActual<typeof ChildProcessModule>('node:child_process')
const originalPlatform = process.platform
let orphanPid: number | null = null

afterEach(() => {
  vi.mocked(spawn).mockClear()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  vi.useRealTimers()
  if (orphanPid) {
    try {
      process.kill(orphanPid, 'SIGKILL')
    } catch {
      /* already gone */
    }
    orphanPid = null
  }
})

// Like `start /b`: the shell exits at once while a background child that ignores SIGTERM keeps its output pipes.
const ORPHAN =
  'process.on("SIGTERM", () => {}); console.log(process.pid); setInterval(() => {}, 1000)'
const spawnOrphan = (options: SpawnOptions): string =>
  `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(ORPHAN)}], ${JSON.stringify(options)})`
// detached: on Windows a child outlives its parent only when detached; on POSIX it would leave the group.
const ROOTS = {
  'holds-pipes': `${spawnOrphan({ stdio: 'inherit', detached: originalPlatform === 'win32' })}.unref()`,
  'own-session': `${spawnOrphan({ stdio: 'inherit', detached: true })}.unref()`,
  // The root holds the pipes until SIGTERM ends it; the orphan stays in its group.
  'released-pipes': `${spawnOrphan({ stdio: ['ignore', 'pipe', 'ignore'] })}.stdout.pipe(process.stdout); setInterval(() => {}, 1000)`,
  // The orphan's launcher exits, so taskkill's parent-pid walk from the live root cannot reach it.
  'reparented-orphan': `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(
    `${spawnOrphan({ stdio: 'inherit', detached: true })}.unref()`
  )}], { stdio: "inherit" }).unref(); setInterval(() => {}, 1000)`
}

async function startPrecheckWithOrphan(orphan: keyof typeof ROOTS = 'holds-pipes'): Promise<{
  result: ReturnType<typeof runAutomationPrecheck>
  root: ChildProcess
}> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const spawned = new Promise<ChildProcess>((resolveSpawned) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub only serves runLocalPrecheck's (command, options) overload.
    vi.mocked(spawn).mockImplementationOnce(((_command: string, options: SpawnOptions) => {
      const child = realSpawn(process.execPath, ['-e', ROOTS[orphan]], {
        ...options,
        shell: false
      })
      resolveSpawned(child)
      return child
    }) as typeof spawn)
  })
  const result = runAutomationPrecheck({
    precheck: { command: 'start /b npm run dev', timeoutSeconds: 5 },
    target: { type: 'local', cwd: process.cwd() }
  })
  const root = await spawned
  if (!root.stdout) {
    throw new Error('precheck spawned without an output pipe')
  }
  const [pidChunk] = await once(root.stdout, 'data')
  orphanPid = Number(String(pidChunk).trim())
  if (
    orphan !== 'released-pipes' &&
    orphan !== 'reparented-orphan' &&
    !childProcessHasExited(root)
  ) {
    await once(root, 'exit')
  }
  return { result, root }
}

async function flushTurns(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

// The SIGKILL grace runs on the fake clock; the group-quiescence probes after it run on real time.
function passKillGrace(): void {
  vi.advanceTimersByTime(2000)
  vi.useRealTimers()
}

it('times out a Windows precheck whose shell exited while an orphan holds its output pipes', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const { result } = await startPrecheckWithOrphan()

  vi.advanceTimersByTime(5000)

  await expect(result).resolves.toMatchObject({
    exitCode: null,
    timedOut: true,
    error: 'Precheck timed out after 5s.'
  })
})

it('settles a timed-out Windows precheck while a reparented orphan holds its output pipes', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const { result } = await startPrecheckWithOrphan('reparented-orphan')

  vi.advanceTimersByTime(5000)

  await expect(result).resolves.toMatchObject({
    exitCode: null,
    timedOut: true,
    error: 'Precheck timed out after 5s.',
    stdout: `${orphanPid}\n`
  })
})

it.runIf(process.platform === 'win32')(
  'runs every line of a multi-line Windows precheck, not only the first',
  async () => {
    const result = await runAutomationPrecheck({
      precheck: { command: 'echo first\r\necho second\nexit 7', timeoutSeconds: 30 },
      target: { type: 'local', cwd: process.cwd() }
    })

    expect(result).toMatchObject({ exitCode: 7, timedOut: false, error: null })
    expect(result.stdout.replace(/\r/g, '')).toBe('first\nsecond\n')

    const lastLineDecides = await runAutomationPrecheck({
      precheck: { command: 'cmd /c exit 3\necho after\nexit 0', timeoutSeconds: 30 },
      target: { type: 'local', cwd: process.cwd() }
    })

    expect(lastLineDecides).toMatchObject({ exitCode: 0, timedOut: false, error: null })
    expect(lastLineDecides.stdout.replace(/\r/g, '')).toBe('after\n')
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps waiting for the POSIX group kill when an orphan ignores SIGTERM',
  async () => {
    const { result } = await startPrecheckWithOrphan()
    let settled = false
    void result.then(() => {
      settled = true
    })

    vi.advanceTimersByTime(5000)
    await flushTurns()
    expect(settled).toBe(false)

    passKillGrace()
    await expect(result).resolves.toMatchObject({ timedOut: true })
  }
)

it.skipIf(process.platform === 'win32')(
  'SIGKILLs a group member that ignored SIGTERM after the root released the pipes',
  async () => {
    const { result, root } = await startPrecheckWithOrphan('released-pipes')
    let settled = false
    void result.then(() => {
      settled = true
    })

    vi.advanceTimersByTime(5000)
    await once(root, 'close')
    await flushTurns()
    expect(settled).toBe(false)

    passKillGrace()
    await expect(result).resolves.toMatchObject({ timedOut: true })
    await vi.waitFor(() => expect(processGroupExists(Number(root.pid))).toBe(false))
  }
)

it.skipIf(process.platform === 'win32')(
  'settles a timed-out POSIX precheck while a descendant in its own session holds the pipes',
  async () => {
    const { result } = await startPrecheckWithOrphan('own-session')

    vi.advanceTimersByTime(5000)

    await expect(result).resolves.toMatchObject({
      exitCode: null,
      timedOut: true,
      error: 'Precheck timed out after 5s.'
    })
  }
)

function mockSshConnection() {
  const channel = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), close: vi.fn() })
  const execWithClosedStdin = vi.fn(async (_command: string) => channel)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the precheck only reads getConnection from the manager.
  vi.mocked(getSshConnectionManager).mockReturnValue({
    getConnection: () => ({ getState: () => ({ status: 'connected' }), execWithClosedStdin })
  } as unknown as ReturnType<typeof getSshConnectionManager>)
  return { channel, execWithClosedStdin }
}

it('withdraws an open SSH precheck without waiting for a close acknowledgement', async () => {
  vi.useFakeTimers()
  const { channel } = mockSshConnection()
  const controller = new AbortController()
  const result = runAutomationPrecheck({
    precheck: { command: 'check', timeoutSeconds: 5 },
    target: { type: 'ssh', cwd: '/repo', connectionId: 'host' },
    signal: controller.signal
  })
  await vi.advanceTimersByTimeAsync(0)
  channel.emit('data', Buffer.from('partial'))
  controller.abort(new Error('withdrawn'))

  expect(channel.close).toHaveBeenCalled()
  await expect(result).resolves.toMatchObject({
    exitCode: null,
    error: 'withdrawn',
    stdout: 'partial'
  })
})

async function sshPrecheckCommand(cwd: string, command: string): Promise<string> {
  const { channel, execWithClosedStdin } = mockSshConnection()
  const result = runAutomationPrecheck({
    precheck: { command, timeoutSeconds: 5 },
    target: { type: 'ssh', cwd, connectionId: 'host' }
  })
  await vi.waitFor(() => expect(execWithClosedStdin).toHaveBeenCalled())
  channel.emit('close', 0)
  await result
  return execWithClosedStdin.mock.calls[0][0]
}

it.skipIf(process.platform === 'win32')(
  'runs an SSH precheck in its cwd, and no part of it when the cwd is missing',
  async () => {
    const command = 'false || pwd; pwd\npwd'
    const missing = await sshPrecheckCommand("/nonexistent/orca it's gone", command)
    const cwd = realpathSync(tmpdir())
    const present = await sshPrecheckCommand(cwd, command)

    // Both SSH transports send the command through this wrapper to the remote login shell.
    const outcome = (remoteCommand: string) => {
      const run = spawnSync('/bin/sh', ['-c', wrapRemoteCommandForPosixShell(remoteCommand)], {
        encoding: 'utf8'
      })
      return { stdout: run.stdout, succeeded: run.status === 0 }
    }
    expect(outcome(missing)).toEqual({ stdout: '', succeeded: false })
    expect(outcome(present)).toEqual({ stdout: `${cwd}\n`.repeat(3), succeeded: true })
  }
)

it('keeps UTF-8 characters that SSH packets split', async () => {
  const { channel, execWithClosedStdin } = mockSshConnection()
  const result = runAutomationPrecheck({
    precheck: { command: 'check', timeoutSeconds: 5 },
    target: { type: 'ssh', cwd: '/repo', connectionId: 'host' }
  })
  await vi.waitFor(() => expect(execWithClosedStdin).toHaveBeenCalled())
  for (const byte of Buffer.from('校验成功 🌊\n')) {
    channel.emit('data', Buffer.from([byte]))
  }
  for (const byte of Buffer.from('Résumé')) {
    channel.stderr.emit('data', Buffer.from([byte]))
  }
  channel.emit('close', 0)

  await expect(result).resolves.toMatchObject({
    exitCode: 0,
    stdout: '校验成功 🌊\n',
    stderr: 'Résumé'
  })
})

it('merges caller env into a local precheck spawn', async () => {
  let seenEnv: NodeJS.ProcessEnv | undefined
  vi.mocked(spawn).mockImplementationOnce(((_command: string, options: SpawnOptions) => {
    seenEnv = options.env
    const child = realSpawn(process.execPath, ['-e', 'process.exit(0)'], {
      ...options,
      shell: false
    })
    return child
  }) as typeof spawn)

  await expect(
    runAutomationPrecheck({
      precheck: { command: 'true', timeoutSeconds: 30 },
      target: { type: 'local', cwd: process.cwd() },
      env: { ORCA_AGENT_SESSION_ID: 'precheck-bot-session' }
    })
  ).resolves.toMatchObject({ exitCode: 0, timedOut: false, error: null })

  expect(seenEnv?.ORCA_AGENT_SESSION_ID).toBe('precheck-bot-session')
})
