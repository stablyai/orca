import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as ChildProcessModule from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import {
  childProcessHasExited,
  processGroupExists
} from '@orca/process-host/process-tree-termination'
import {
  PRECHECK_IDENTITY_INVALID_ERROR,
  PRECHECK_START_FAILED_ERROR,
  type AutomationPrecheckInvocation
} from '../../../shared/automations/launch/automation-precheck'
import { wrapRemoteCommandForPosixShell } from '../../ssh/remote-exec/ssh-posix-command-wrapper'
import { getSshConnectionManager } from '../../ssh/targets/ssh-target-registry'
import {
  buildAutomationPrecheckEnv,
  buildSshAutomationPrecheckCommand,
  runAutomationPrecheck
} from './precheck-runner'

const SAMPLE_INVOCATION: AutomationPrecheckInvocation = {
  automationId: '11111111-1111-4111-8111-111111111111',
  runId: '22222222-2222-4222-8222-222222222222',
  scheduledFor: 1_794_335_400_000
}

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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub only serves runLocalPrecheck's (command, options) overload.
  vi.mocked(spawn).mockImplementationOnce(((_command: string, options: SpawnOptions) =>
    realSpawn(process.execPath, ['-e', ROOTS[orphan]], {
      ...options,
      shell: false
    })) as typeof spawn)
  const result = runAutomationPrecheck({
    precheck: { command: 'start /b npm run dev', timeoutSeconds: 5 },
    target: { type: 'local', cwd: process.cwd() },
    invocation: SAMPLE_INVOCATION
  })
  const root = vi.mocked(spawn).mock.results[0].value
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

async function sshPrecheckCommand(
  cwd: string,
  command: string,
  invocation: AutomationPrecheckInvocation = SAMPLE_INVOCATION
): Promise<string> {
  const { channel, execWithClosedStdin } = mockSshConnection()
  const result = runAutomationPrecheck({
    precheck: { command, timeoutSeconds: 5 },
    target: { type: 'ssh', cwd, connectionId: 'host' },
    invocation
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
    target: { type: 'ssh', cwd: '/repo', connectionId: 'host' },
    invocation: SAMPLE_INVOCATION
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

it.skipIf(process.platform === 'win32')(
  'isolates per-run ORCA_AUTOMATION_* variables across concurrent local prechecks without mutating process.env',
  async () => {
    const previous = {
      ORCA_AUTOMATION_ID: process.env.ORCA_AUTOMATION_ID,
      ORCA_AUTOMATION_RUN_ID: process.env.ORCA_AUTOMATION_RUN_ID,
      ORCA_AUTOMATION_SCHEDULED_FOR: process.env.ORCA_AUTOMATION_SCHEDULED_FOR
    }
    process.env.ORCA_AUTOMATION_ID = 'stale-automation'
    process.env.ORCA_AUTOMATION_RUN_ID = 'stale-run'
    process.env.ORCA_AUTOMATION_SCHEDULED_FOR = '1'
    try {
      const command =
        'printf "%s|%s|%s" "$ORCA_AUTOMATION_ID" "$ORCA_AUTOMATION_RUN_ID" "$ORCA_AUTOMATION_SCHEDULED_FOR"'
      const first = {
        automationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        runId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        scheduledFor: 1_794_335_400_000
      }
      const second = {
        automationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        runId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        scheduledFor: 1_794_339_000_000
      }
      const [firstResult, secondResult] = await Promise.all([
        runAutomationPrecheck({
          precheck: { command, timeoutSeconds: 5 },
          target: { type: 'local', cwd: tmpdir() },
          invocation: first
        }),
        runAutomationPrecheck({
          precheck: { command, timeoutSeconds: 5 },
          target: { type: 'local', cwd: tmpdir() },
          invocation: second
        })
      ])
      expect(firstResult).toMatchObject({
        exitCode: 0,
        stdout:
          'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa|bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb|1794335400000'
      })
      expect(secondResult).toMatchObject({
        exitCode: 0,
        stdout:
          'cccccccc-cccc-4ccc-8ccc-cccccccccccc|dddddddd-dddd-4ddd-8ddd-dddddddddddd|1794339000000'
      })
      expect(process.env.ORCA_AUTOMATION_ID).toBe('stale-automation')
      expect(process.env.ORCA_AUTOMATION_RUN_ID).toBe('stale-run')
      expect(process.env.ORCA_AUTOMATION_SCHEDULED_FOR).toBe('1')
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    }
  }
)

it('strips case-variant ORCA_AUTOMATION_* keys on win32 without mutating the base env', () => {
  const base: NodeJS.ProcessEnv = {
    PATH: 'C:\\Windows\\System32',
    orca_automation_run_id: 'stale-lower',
    Orca_Automation_Id: 'stale-mixed',
    orca_automation_scheduled_for: '99'
  }
  const built = buildAutomationPrecheckEnv(base, SAMPLE_INVOCATION, 'win32')
  expect(built).toEqual({
    PATH: 'C:\\Windows\\System32',
    ORCA_AUTOMATION_ID: '11111111-1111-4111-8111-111111111111',
    ORCA_AUTOMATION_RUN_ID: '22222222-2222-4222-8222-222222222222',
    ORCA_AUTOMATION_SCHEDULED_FOR: '1794335400000'
  })
  expect(base.orca_automation_run_id).toBe('stale-lower')
})

it('returns fixed error text when local spawn throws synchronously', async () => {
  vi.mocked(spawn).mockImplementationOnce(() => {
    throw new Error('secret-env-detail')
  })
  const result = await runAutomationPrecheck({
    precheck: { command: 'echo ok', timeoutSeconds: 5 },
    target: { type: 'local', cwd: tmpdir() },
    invocation: SAMPLE_INVOCATION
  })
  expect(result).toMatchObject({
    command: 'echo ok',
    exitCode: null,
    timedOut: false,
    error: PRECHECK_START_FAILED_ERROR
  })
})

it.skipIf(process.platform === 'win32')(
  'quotes SSH precheck variables safely, fails closed on export/cd, and preserves comments, heredocs, and dash-prefixed cwds',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-precheck-'))
    const sentinel = join(dir, 'S')
    const dashDir = join(dir, '-precheck-cwd')
    mkdirSync(dashDir)
    const runWrapped = (remoteCommand: string, cwd = dir) =>
      spawnSync('/bin/sh', ['-c', wrapRemoteCommandForPosixShell(remoteCommand)], {
        cwd,
        encoding: 'utf8'
      })
    try {
      const hostileInvocation: AutomationPrecheckInvocation = {
        automationId: `a;$(touch ${sentinel})`,
        runId: `b\`touch ${sentinel}\`'c`,
        scheduledFor: 1_794_335_400_000
      }
      const echoCmd = buildSshAutomationPrecheckCommand(
        dir,
        'printf "%s|%s|%s" "$ORCA_AUTOMATION_ID" "$ORCA_AUTOMATION_RUN_ID" "$ORCA_AUTOMATION_SCHEDULED_FOR"',
        hostileInvocation
      )
      const echoRun = runWrapped(echoCmd)
      expect(echoRun.status).toBe(0)
      expect(echoRun.stdout).toBe(
        `${hostileInvocation.automationId}|${hostileInvocation.runId}|1794335400000`
      )
      expect(existsSync(sentinel)).toBe(false)

      const readonlyCmd = `readonly ORCA_AUTOMATION_RUN_ID=x;\n${buildSshAutomationPrecheckCommand(
        dir,
        'printf MARKER',
        SAMPLE_INVOCATION
      )}`
      const readonlyRun = runWrapped(readonlyCmd)
      expect(readonlyRun.status).not.toBe(0)
      expect(readonlyRun.stdout).not.toContain('MARKER')

      const missingCwdCmd = buildSshAutomationPrecheckCommand(
        join(dir, 'missing-cwd'),
        'false || true',
        SAMPLE_INVOCATION
      )
      expect(runWrapped(missingCwdCmd).status).not.toBe(0)

      const dashCwdRun = runWrapped(
        buildSshAutomationPrecheckCommand('-precheck-cwd', 'pwd', SAMPLE_INVOCATION),
        dir
      )
      expect(dashCwdRun.status).toBe(0)
      expect(realpathSync(dashCwdRun.stdout.trim())).toBe(realpathSync(dashDir))

      const commentRun = runWrapped(
        buildSshAutomationPrecheckCommand(
          dir,
          'printf "%s" "$ORCA_AUTOMATION_RUN_ID" # trailing comment',
          SAMPLE_INVOCATION
        )
      )
      expect(commentRun.status).toBe(0)
      expect(commentRun.stdout).toBe('22222222-2222-4222-8222-222222222222')

      const heredocRun = runWrapped(
        buildSshAutomationPrecheckCommand(
          dir,
          'cat <<EOF\n$ORCA_AUTOMATION_RUN_ID|$ORCA_AUTOMATION_SCHEDULED_FOR\nEOF',
          SAMPLE_INVOCATION
        )
      )
      expect(heredocRun.status).toBe(0)
      expect(heredocRun.stdout).toBe('22222222-2222-4222-8222-222222222222|1794335400000\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

it('validates invocation before looking up an SSH connection', async () => {
  vi.mocked(getSshConnectionManager).mockClear()
  const result = await runAutomationPrecheck({
    precheck: { command: 'echo ok', timeoutSeconds: 5 },
    target: { type: 'ssh', cwd: '/repo', connectionId: 'disconnected-host' },
    invocation: {
      automationId: SAMPLE_INVOCATION.automationId,
      runId: SAMPLE_INVOCATION.runId,
      scheduledFor: Number.MAX_SAFE_INTEGER
    }
  })
  expect(result).toMatchObject({
    command: 'echo ok',
    exitCode: null,
    timedOut: false,
    error: PRECHECK_IDENTITY_INVALID_ERROR
  })
  expect(getSshConnectionManager).not.toHaveBeenCalled()
})
