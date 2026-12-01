import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcadInstanceLockError } from '../../orcad/instance-lock/orcad-data-root-privacy'
import {
  readOrcadProcessIncarnation,
  readOrcadProcessStartedAtMs
} from '../../orcad/instance-lock/orcad-process-start-time'
import { profileStateAccessBootIdentity } from '../../persistence/profile-state/access/profile-state-access-identity'
import { isProcessAlive } from '../../daemon/endpoint/identity/daemon-process-inspection'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../../shared/app-lifecycle/launch/single-instance-exit-code'
import { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import {
  fenceDaemonOwnershipLoss,
  getDaemonProvider,
  getProviderRelayHostClients,
  replaceDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { cleanupDaemonForProtocol } from '../../daemon/launch/daemon-protocol-cleanup'
import { getDaemonPidPath } from '../../daemon/launch/daemon-spawner'
import { DegradedDaemonPtyProvider } from '../../daemon/providers/routing/degraded-daemon-pty-provider'
import { LocalPtyProvider } from '../../providers/local-pty/local-pty-provider'
import { readLocalFileContent } from '../../filesystem/local-file-io/filesystem-file-content-inspection'
import { acquireDesktopProfileInstanceLock } from './desktop-profile-instance-lock'
import {
  acquireRuntimeOwnerLock,
  readRuntimeOwnerRecord,
  RUNTIME_OWNER_LOCK_FILE,
  RUNTIME_OWNER_RECORD_FILE,
  type RuntimeOwnerRecord,
  type RuntimeOwnerRole
} from './runtime-owner-lock'

const electronMocks = vi.hoisted(() => ({
  exit: vi.fn(),
  showErrorBox: vi.fn(),
  whenReady: vi.fn(() => Promise.resolve())
}))

vi.mock('electron', () => ({
  app: {
    exit: electronMocks.exit,
    whenReady: electronMocks.whenReady,
    getPath: () => tmpdir()
  },
  dialog: {
    showErrorBox: electronMocks.showErrorBox
  }
}))

import {
  acquireDesktopProfileLockOrExplain,
  acquireRuntimeOwnerLockOrExplain,
  releaseMainProcessInstanceLocks
} from '../main-process-preflight-failure'
import { mainProcessState as state } from '../main-process-state'

const roots: string[] = []
const children: ChildProcess[] = []

function makeProfileRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-runtime-owner-lock-'))
  roots.push(root)
  return root
}

async function spawnSqliteLockHolder(
  profileDir: string,
  options: {
    role: RuntimeOwnerRole
    profilePath?: string
    startedAtMsOverride?: number | null
    linuxStartTicksOverride?: string
    bootIdOverride?: string
    launcherPid?: number
    ignoreSigterm?: boolean
  }
): Promise<ChildProcess> {
  const lockPath = join(profileDir, RUNTIME_OWNER_LOCK_FILE)
  const recordPath = join(profileDir, RUNTIME_OWNER_RECORD_FILE)
  const script = [
    ...(options.ignoreSigterm ? ["process.on('SIGTERM', () => {});"] : []),
    "const { DatabaseSync } = require('node:sqlite');",
    'const db = new DatabaseSync(process.argv[1]);',
    "db.exec('PRAGMA busy_timeout = 250; BEGIN EXCLUSIVE;');",
    "process.stdout.write('ready\\n');",
    'setInterval(() => {}, 60000);'
  ].join(' ')
  const child = spawn(process.execPath, ['-e', script, lockPath], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  children.push(child)
  await new Promise<void>((resolveReady, rejectReady) => {
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      if (stdout.includes('ready')) {
        resolveReady()
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.once('exit', (code, signal) => {
      if (!stdout.includes('ready')) {
        rejectReady(
          new Error(`Holder exited before ready (code=${code}, signal=${signal}): ${stderr}`)
        )
      }
    })
  })
  const pid = child.pid!
  const incarnation = readOrcadProcessIncarnation(pid)
  const bootId = options.bootIdOverride ?? incarnation?.bootId ?? profileStateAccessBootIdentity()
  const record: RuntimeOwnerRecord = {
    pid,
    startedAtMs:
      options.startedAtMsOverride !== undefined
        ? options.startedAtMsOverride
        : readOrcadProcessStartedAtMs(pid),
    ...(bootId ? { bootId } : {}),
    ...(options.launcherPid !== undefined ? { launcherPid: options.launcherPid } : {}),
    ...(incarnation
      ? {
          linuxStartTicks: options.linuxStartTicksOverride ?? incarnation.linuxStartTicks,
          bootId: options.bootIdOverride ?? incarnation.bootId
        }
      : {}),
    identity: String(process.getuid?.() ?? 'unknown'),
    role: options.role,
    profilePath: options.profilePath ?? profileDir,
    acquiredAt: '2026-11-29T00:00:00.000Z',
    nonce: `holder-${pid}`
  }
  writeFileSync(recordPath, JSON.stringify(record), { mode: 0o600 })
  return child
}

async function waitForChildExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return
  }
  await new Promise<void>((resolveExit) => {
    child.once('exit', () => resolveExit())
  })
}

afterEach(async () => {
  releaseMainProcessInstanceLocks()
  state.isServeMode = false
  electronMocks.exit.mockReset()
  electronMocks.showErrorBox.mockReset()
  electronMocks.whenReady.mockClear()
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL')
      } catch {
        // Already exited.
      }
      await waitForChildExit(child)
    }
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('runtime-owner lock invariants (§11)', () => {
  it('never lets two owners hold the lock at once, and a SIGKILLed holder releases it immediately', async () => {
    const profile = makeProfileRoot()
    const holder = await spawnSqliteLockHolder(profile, { role: 'main' })

    const blocked = await acquireRuntimeOwnerLock(profile, {
      waitBudgetMs: 40,
      pollIntervalMs: 10,
      write: () => {}
    })
    expect(blocked).toMatchObject({ state: 'blocked', code: 'held' })
    expect(isProcessAlive(holder.pid!)).toBe(true)

    holder.kill('SIGKILL')
    await waitForChildExit(holder)

    const acquired = await acquireRuntimeOwnerLock(profile, {
      waitBudgetMs: 0,
      write: () => {}
    })
    expect(acquired.state).toBe('acquired')
    if (acquired.state === 'acquired') {
      expect((await readRuntimeOwnerRecord(acquired.lock.recordPath))?.pid).toBe(process.pid)
      acquired.lock.release()
    }
  })

  it('reaps a wedged backend holder (even ignoring SIGTERM) only when launcher is dead and profile, boot ID, and process identity strictly match', async () => {
    const mismatchedProfile = makeProfileRoot()
    const wrongProfileHolder = await spawnSqliteLockHolder(mismatchedProfile, {
      role: 'backend',
      launcherPid: 999_999,
      profilePath: join(mismatchedProfile, 'other-profile')
    })
    const refusedWrongProfile = await acquireRuntimeOwnerLock(mismatchedProfile, {
      waitBudgetMs: 20,
      pollIntervalMs: 10,
      write: () => {}
    })
    expect(refusedWrongProfile).toMatchObject({ state: 'blocked', code: 'held' })
    expect(isProcessAlive(wrongProfileHolder.pid!)).toBe(true)

    const wrongBootProfile = makeProfileRoot()
    const wrongBootHolder = await spawnSqliteLockHolder(wrongBootProfile, {
      role: 'backend',
      launcherPid: 999_999,
      bootIdOverride: '00000000-0000-0000-0000-000000000000'
    })
    const refusedWrongBoot = await acquireRuntimeOwnerLock(wrongBootProfile, {
      waitBudgetMs: 20,
      pollIntervalMs: 10,
      bootId: () => '11111111-1111-1111-1111-111111111111',
      write: () => {}
    })
    expect(refusedWrongBoot).toMatchObject({ state: 'blocked', code: 'held' })
    expect(isProcessAlive(wrongBootHolder.pid!)).toBe(true)

    // A healthy backend whose launcher is still alive must never be reaped.
    const liveLauncherProfile = makeProfileRoot()
    const liveLauncher = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000);'], {
      stdio: 'ignore'
    })
    children.push(liveLauncher)
    const liveBackendHolder = await spawnSqliteLockHolder(liveLauncherProfile, {
      role: 'backend',
      launcherPid: liveLauncher.pid!
    })
    const refusedLiveLauncher = await acquireRuntimeOwnerLock(liveLauncherProfile, {
      waitBudgetMs: 20,
      pollIntervalMs: 10,
      write: () => {}
    })
    expect(refusedLiveLauncher).toMatchObject({ state: 'blocked', code: 'held' })
    expect(isProcessAlive(liveBackendHolder.pid!)).toBe(true)

    // An orphaned wedged backend whose launcher exited IS reaped even if it ignores SIGTERM.
    const wedgedProfile = makeProfileRoot()
    const deadLauncher = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
    await waitForChildExit(deadLauncher)
    const wedgedBackend = await spawnSqliteLockHolder(wedgedProfile, {
      role: 'backend',
      launcherPid: deadLauncher.pid!,
      ignoreSigterm: true
    })
    const reaped = await acquireRuntimeOwnerLock(wedgedProfile, {
      waitBudgetMs: 20,
      pollIntervalMs: 10,
      reapExitWaitMs: 3_000,
      write: () => {}
    })
    expect(reaped.state).toBe('acquired')
    await waitForChildExit(wedgedBackend)
    expect(isProcessAlive(wedgedBackend.pid!)).toBe(false)
    if (reaped.state === 'acquired') {
      reaped.lock.release()
    }
  })

  it('admits exactly one winner on simultaneous launch burst and leaves downgrade profile lock clean', async () => {
    const profile = makeProfileRoot()
    const lockPath = join(profile, RUNTIME_OWNER_LOCK_FILE)
    const raceScript = [
      "const { DatabaseSync } = require('node:sqlite');",
      'try {',
      '  const db = new DatabaseSync(process.argv[1]);',
      "  db.exec('PRAGMA busy_timeout = 50; BEGIN EXCLUSIVE;');",
      "  process.stdout.write('won\\n');",
      '  setTimeout(() => { db.close(); process.exit(0); }, 400);',
      '} catch {',
      "  process.stdout.write('lost\\n');",
      '  process.exit(0);',
      '}'
    ].join(' ')
    const runRacer = (): Promise<string> =>
      new Promise((resolveResult) => {
        const child = spawn(process.execPath, ['-e', raceScript, lockPath], {
          stdio: ['ignore', 'pipe', 'ignore']
        })
        children.push(child)
        let out = ''
        child.stdout?.on('data', (chunk: Buffer) => {
          out += chunk.toString('utf8')
        })
        child.once('exit', () => resolveResult(out.trim()))
      })
    const outcomes = await Promise.all([runRacer(), runRacer()])
    expect(outcomes.sort()).toEqual(['lost', 'won'])

    // Downgrade to a release without runtime-owner.sqlite still acquires and releases orcad.lock cleanly.
    const downgraded = acquireDesktopProfileInstanceLock(profile, undefined, () => {})
    expect(downgraded.state).toBe('acquired')
    if (downgraded.state === 'acquired') {
      downgraded.lock.release()
    }
  })

  it('adds zero recurring timers or callbacks at idle and permanently fences DaemonClient on loss', async () => {
    const profile = makeProfileRoot()
    vi.useFakeTimers()
    try {
      const acquired = await acquireRuntimeOwnerLock(profile, {
        waitBudgetMs: 0,
        write: () => {}
      })
      expect(acquired.state).toBe('acquired')
      if (acquired.state !== 'acquired') {
        return
      }
      try {
        expect(vi.getTimerCount()).toBe(0)
        // Same-process file reads must refuse the held lock inode so POSIX fcntl locks stay intact.
        await expect(readLocalFileContent(acquired.lock.path)).rejects.toThrow(
          'Cannot read an active runtime owner lock file'
        )
        // Unrelated profile writes (e.g. orcad.lock heartbeat) must trigger zero timers/callbacks.
        writeFileSync(join(profile, 'orcad.lock'), 'heartbeat')
        vi.advanceTimersByTime(600_000)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        acquired.lock.release()
      }
    } finally {
      vi.useRealTimers()
    }

    const clientA = new DaemonClient({
      socketPath: join(tmpdir(), 'nonexistent-a.sock'),
      tokenPath: join(tmpdir(), 'nonexistent-a.token')
    })
    const clientB = new DaemonClient({
      socketPath: join(tmpdir(), 'nonexistent-b.sock'),
      tokenPath: join(tmpdir(), 'nonexistent-b.token')
    })
    expect(clientA.clientId).not.toBe(clientB.clientId)
    clientA.fence()
    await expect(clientA.ensureConnected()).rejects.toThrow('Daemon owner lock lost')
    const adapter = new DaemonPtyAdapter({
      socketPath: join(tmpdir(), 'nonexistent-adapter.sock'),
      tokenPath: join(tmpdir(), 'nonexistent-adapter.token')
    })
    adapter.fenceOwnershipLoss()
    await expect(adapter.listProcesses()).rejects.toThrow('Daemon owner lock lost')

    fenceDaemonOwnershipLoss()
    const postFenceAdapter = new DaemonPtyAdapter({
      socketPath: join(tmpdir(), 'nonexistent-post-fence.sock'),
      tokenPath: join(tmpdir(), 'nonexistent-post-fence.token')
    })
    replaceDaemonProvider(postFenceAdapter)
    expect(getDaemonProvider()).toBeNull()
    expect(getProviderRelayHostClients()).toEqual([])
    await expect(postFenceAdapter.listProcesses()).rejects.toThrow('Daemon owner lock lost')
  })

  it('fails closed on every profile-lock and runtime-owner lock error', async () => {
    const profile = makeProfileRoot()
    for (const [code, expectedState] of [
      ['orcad_instance_lock_held', 'held'],
      ['orcad_instance_lock_holder_unverifiable', 'held'],
      ['orcad_instance_lock_unreadable', 'failed'],
      ['orcad_instance_lock_foreign_identity', 'failed'],
      ['orcad_data_root_unusable', 'failed']
    ] as const) {
      const result = acquireDesktopProfileInstanceLock(
        profile,
        () => {
          throw new OrcadInstanceLockError(code, `simulated ${code}`)
        },
        () => {}
      )
      expect(result).toEqual({ state: expectedState, message: `simulated ${code}` })
    }

    // Unreadable profile lock (directory at orcad.lock) must block activation, never continue.
    const unreadableProfile = makeProfileRoot()
    mkdirSync(join(unreadableProfile, 'orcad.lock'), { recursive: true })
    expect(acquireDesktopProfileLockOrExplain(unreadableProfile)).toBe(false)
    expect(electronMocks.exit).toHaveBeenCalledWith(1)

    electronMocks.exit.mockReset()
    // Unusable runtime-owner lock (directory at runtime-owner.sqlite) must block activation.
    const unusableOwnerProfile = makeProfileRoot()
    mkdirSync(join(unusableOwnerProfile, RUNTIME_OWNER_LOCK_FILE), { recursive: true })
    const admitted = await acquireRuntimeOwnerLockOrExplain(unusableOwnerProfile, {
      waitBudgetMs: 0,
      write: () => {}
    })
    expect(admitted).toBe(false)
    expect(electronMocks.exit).toHaveBeenCalledWith(1)

    electronMocks.exit.mockReset()
    // Held runtime-owner lock blocks with SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE.
    const heldProfile = makeProfileRoot()
    await spawnSqliteLockHolder(heldProfile, { role: 'main' })
    const heldAdmitted = await acquireRuntimeOwnerLockOrExplain(heldProfile, {
      waitBudgetMs: 25,
      pollIntervalMs: 10,
      write: () => {}
    })
    expect(heldAdmitted).toBe(false)
    expect(electronMocks.exit).toHaveBeenCalledWith(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
  })

  it('aborts daemon protocol cleanup on ownership loss and disposes degraded fallback listeners', async () => {
    // Destructive protocol cleanup must abort immediately when ownership is lost without unlinking pid files.
    const runtimeDir = makeProfileRoot()
    const pidPath = getDaemonPidPath(runtimeDir, 1)
    writeFileSync(pidPath, '999999')
    await expect(
      cleanupDaemonForProtocol(runtimeDir, 1, undefined, {
        isOwnershipLost: () => true
      })
    ).rejects.toThrow('Daemon owner lock lost')
    expect(existsSync(pidPath)).toBe(true)

    // Disposing an uninstalled degraded provider detaches its fallback onData/onExit listeners.
    const fallback = new LocalPtyProvider()
    let dataListeners = 0
    let exitListeners = 0
    const origOnData = fallback.onData.bind(fallback)
    const origOnExit = fallback.onExit.bind(fallback)
    fallback.onData = (cb) => {
      dataListeners += 1
      const unsub = origOnData(cb)
      return () => {
        dataListeners -= 1
        unsub()
      }
    }
    fallback.onExit = (cb) => {
      exitListeners += 1
      const unsub = origOnExit(cb)
      return () => {
        exitListeners -= 1
        unsub()
      }
    }
    const current = new DaemonPtyAdapter({
      socketPath: join(tmpdir(), 'nonexistent-degraded.sock'),
      tokenPath: join(tmpdir(), 'nonexistent-degraded.token')
    })
    const degraded = new DegradedDaemonPtyProvider({ current, legacy: [], fallback })
    expect(dataListeners).toBe(1)
    expect(exitListeners).toBe(1)
    degraded.disposeProviderOnly()
    expect(dataListeners).toBe(0)
    expect(exitListeners).toBe(0)
  })
})
