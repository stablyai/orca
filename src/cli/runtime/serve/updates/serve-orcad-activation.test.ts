import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCAD_SUPERVISOR_READY_MESSAGE_TYPE,
  ORCAD_TARBALL_CORE_ARTIFACTS,
  orcadPendingActivationPath,
  orcadUpdateNoticePath,
  parseOrcadUpdateFailureNotice
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { readOrcadActivationRecord } from '../../../../main/managed-server/activation/orcad-activation-record-store'
import { writeOrcadActivationTransaction } from '../../../../main/managed-server/activation/orcad-activation-transaction-store'
import { createOrcadActivationTransaction } from '../../../../main/managed-server/activation/orcad-activation-transaction-transitions'
import { createLocalOrcadHostTransport } from '../../../../main/managed-server/install/orcad-local-host-transport'
import type { ServeReadiness } from '../../../../main/server/serve-readiness'
import { getRemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { superviseServeService } from '../supervision/serve-supervised-service'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../../../shared/app-lifecycle/launch/single-instance-exit-code'
import { RELAY_INSTALL_LOCK_NAME } from '../../../../shared/remote-runtime/relay/relay-install-lock-name'
import { currentServeChild } from '../supervision/serve-supervised-stop'
import { spawnAndJudgeForegroundCandidate } from './serve-orcad-candidate-launch'
import { executeSupervisedOrcadCutover } from './serve-orcad-activation'
import {
  recoverInterruptedSupervisorActivation,
  resolveSupervisedOrcadSlot
} from './serve-orcad-slot-selection'

const FIXED_ISO = '2026-11-30T00:00:00.000Z'
const FIXED_DATE = new Date(FIXED_ISO)

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

async function createTarballAndCandidateSlot(
  root: string,
  userDataPath: string,
  options: { baseAppVersion?: string; candidateVersion?: string; candidateAppVersion?: string } = {}
): Promise<{
  appRoot: string
  slotDir: string
  candidateVersion: string
  candidateAppVersion: string
  buildHash: string
  nodeSha256: string
}> {
  const baseAppVersion = options.baseAppVersion ?? '1.4.290'
  const candidateVersion = options.candidateVersion ?? '0.1.0+abcdef123456'
  const candidateAppVersion = options.candidateAppVersion ?? '1.4.300'
  const nodeSha256 = 'a'.repeat(64)

  const appRoot = join(root, 'orca-server')
  await mkdir(join(appRoot, 'orcad'), { recursive: true })
  await mkdir(join(appRoot, 'bin'), { recursive: true })
  await writeFile(
    join(appRoot, 'VERSION'),
    `orca ${baseAppVersion}\norcad 0.1.0+111111111111\nnode 22.14.0\ntarget linux-x64-glibc\n`
  )
  await writeFile(join(appRoot, 'bin', 'orca-ide'), '#!/bin/sh\n')
  await writeFile(join(appRoot, 'orcad', 'orcad.js'), '// base launcher\n')

  const runtimePath = join(
    userDataPath,
    '.orca-remote',
    'runtimes',
    `node-${nodeSha256}`,
    'bin',
    'node'
  )
  await mkdir(join(userDataPath, '.orca-remote', 'runtimes', `node-${nodeSha256}`, 'bin'), {
    recursive: true
  })
  await writeFile(runtimePath, '#!/bin/sh\nexit 0\n')
  await chmod(runtimePath, 0o755)

  const slotDir = join(userDataPath, '.orca-remote', `orcad-${candidateVersion}`)
  await mkdir(join(slotDir, 'out', 'cli'), { recursive: true })
  const launcherBytes = `// candidate ${candidateVersion}\n`
  const buildHash = createHash('sha256').update(launcherBytes).digest('hex').slice(0, 16)
  for (const rel of ORCAD_TARBALL_CORE_ARTIFACTS) {
    const full = join(slotDir, ...rel.split('/'))
    const body =
      rel === 'orcad.js'
        ? launcherBytes
        : rel === '.version'
          ? `${candidateVersion}\n`
          : rel === '.runtime-node'
            ? `${nodeSha256}\n`
            : '{}'
    await writeFile(full, body)
  }
  await writeFile(join(slotDir, '.install-complete'), '')
  return { appRoot, slotDir, candidateVersion, candidateAppVersion, buildHash, nodeSha256 }
}

function makeFakeChild(
  behavior: (
    child: EventEmitter & {
      exitCode: number | null
      signalCode: NodeJS.Signals | null
      kill: () => boolean
    }
  ) => void
): ChildProcess {
  const exitState: { exitCode: number | null; signalCode: NodeJS.Signals | null } = {
    exitCode: null,
    signalCode: null
  }
  const child = Object.assign(new EventEmitter(), {
    pid: 42424,
    exitCode: exitState.exitCode,
    signalCode: exitState.signalCode,
    kill() {
      if (child.exitCode === null && child.signalCode === null) {
        child.signalCode = 'SIGTERM'
        queueMicrotask(() => child.emit('exit', null, 'SIGTERM'))
      }
      return true
    }
  })
  queueMicrotask(() => behavior(child))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EventEmitter test double implements the ChildProcess events and exit/kill surface exercised by cutover tests.
  return child as unknown as ChildProcess
}

function makeReadiness(
  buildHash: string,
  buildVersion: string,
  daemonHealthy: boolean
): ServeReadiness {
  return {
    runtimeId: 'rt-candidate',
    boundEndpoint: 'ws://127.0.0.1:4999',
    advertisedEndpoint: 'ws://127.0.0.1:4999',
    managedWslCliReconciliation: 'settled',
    pairing: {
      available: false,
      reason: 'disabled_by_operator',
      guidance: 'disabled'
    },
    health: {
      buildHash,
      buildVersion,
      nodeVersion: '22.14.0',
      nodeAbi: '127',
      platform: 'linux',
      arch: 'x64',
      pid: 42424,
      terminalDaemon: {
        state: daemonHealthy ? 'live' : 'degraded',
        ownsFreshSessions: daemonHealthy,
        pid: 42425,
        buildVersion,
        entryPath: null,
        protocolVersion: 1,
        cgroupUnit: null,
        selfTest: {
          ok: daemonHealthy,
          coverage: 'pty-spawn',
          verdict: daemonHealthy ? 'healthy' : 'pty-spawn-unhealthy',
          durationMs: 12
        }
      }
    }
  }
}

describe('supervised headless orcad cutover and rollback', () => {
  it('activates a healthy candidate, commits orcad-active.json, and avoids crash-brake strikes', async () => {
    const root = await makeTempDir('orca-cutover-ok-')
    const userDataPath = join(root, 'profile')
    await mkdir(userDataPath, { recursive: true })
    await writeFile(join(userDataPath, 'orca-data.json'), JSON.stringify({ state: 'before' }))
    const fixture = await createTarballAndCandidateSlot(root, userDataPath)

    await writeFile(
      orcadPendingActivationPath(userDataPath),
      JSON.stringify({
        schemaVersion: 1,
        candidateVersion: fixture.candidateVersion,
        candidateAppVersion: fixture.candidateAppVersion,
        buildHash: fixture.buildHash,
        fromVersion: '1.4.290',
        requestedAt: FIXED_ISO,
        incumbentPid: process.pid
      })
    )

    const conn = createLocalOrcadHostTransport()
    const host = getRemoteHostPlatform('linux-x64')
    const result = await executeSupervisedOrcadCutover({
      appRoot: fixture.appRoot,
      userDataPath,
      args: { supervise: true, noPairing: true },
      baseEnv: {},
      exitCode: 0,
      isStopped: () => false,
      conn,
      host,
      readinessTimeoutMs: 5_000,
      log: () => undefined,
      spawnChild: () =>
        makeFakeChild((child) => {
          child.emit('message', {
            type: ORCAD_SUPERVISOR_READY_MESSAGE_TYPE,
            readiness: makeReadiness(fixture.buildHash, fixture.candidateVersion, true)
          })
        })
    })

    expect(result.kind).toBe('activated')
    const record = await readOrcadActivationRecord({ conn, host, remoteHome: userDataPath })
    expect(record.active).toBe(fixture.candidateVersion)
    expect(record.activeAppVersion).toBe(fixture.candidateAppVersion)

    // Active slot wins while >= base tarball, and base tarball wins if operator manually upgrades.
    const selected = await resolveSupervisedOrcadSlot({
      appRoot: fixture.appRoot,
      userDataPath,
      conn,
      host
    })
    expect(selected?.version).toBe(fixture.candidateVersion)

    await writeFile(
      join(fixture.appRoot, 'VERSION'),
      'orca 1.5.0\norcad 0.1.0+999999999999\nnode 22.14.0\ntarget linux-x64-glibc\n'
    )
    const superseded = await resolveSupervisedOrcadSlot({
      appRoot: fixture.appRoot,
      userDataPath,
      conn,
      host
    })
    expect(superseded).toBeNull()
  })

  it('rolls back a candidate that fails daemon health check, writes failure notice, and keeps zero brake strikes', async () => {
    const root = await makeTempDir('orca-cutover-rollback-')
    const userDataPath = join(root, 'profile')
    await mkdir(userDataPath, { recursive: true })
    await writeFile(join(userDataPath, 'orca-data.json'), JSON.stringify({ intact: true }))
    const fixture = await createTarballAndCandidateSlot(root, userDataPath)

    await writeFile(
      orcadPendingActivationPath(userDataPath),
      JSON.stringify({
        schemaVersion: 1,
        candidateVersion: fixture.candidateVersion,
        candidateAppVersion: fixture.candidateAppVersion,
        buildHash: fixture.buildHash,
        fromVersion: '1.4.290',
        requestedAt: FIXED_ISO,
        incumbentPid: process.pid
      })
    )

    const conn = createLocalOrcadHostTransport()
    const host = getRemoteHostPlatform('linux-x64')
    const brakeWrites: unknown[] = []
    let runCount = 0
    let triggerStop: (() => void) | null = null

    const exitCode = await superviseServeService({
      userDataPath,
      executable: process.execPath,
      force: false,
      readInstallEvidence: async () => ({ kind: 'clear' }),
      buildIdentity: () => 'test-build',
      readBrake: () => null,
      writeBrake: (_path, record) => brakeWrites.push(record),
      clearBrake: () => undefined,
      onStopSignal: (listener) => {
        triggerStop = listener
        return () => undefined
      },
      log: () => undefined,
      orcadUpdate: {
        prepareStart: () =>
          recoverInterruptedSupervisorActivation({
            appRoot: fixture.appRoot,
            userDataPath,
            conn,
            host
          }),
        handlePendingActivation: (code, isStopped) =>
          executeSupervisedOrcadCutover({
            appRoot: fixture.appRoot,
            userDataPath,
            args: { supervise: true, noPairing: true },
            baseEnv: {},
            exitCode: code,
            isStopped,
            conn,
            host,
            readinessTimeoutMs: 5_000,
            log: () => undefined,
            spawnChild: () =>
              makeFakeChild((child) => {
                child.emit('message', {
                  type: ORCAD_SUPERVISOR_READY_MESSAGE_TYPE,
                  readiness: makeReadiness(fixture.buildHash, fixture.candidateVersion, false)
                })
              })
          })
      },
      runOnce: async (hooks) => {
        runCount += 1
        if (runCount === 1) {
          // Planned incumbent exit for update.
          return 0
        }
        // Second run is the rolled-back incumbent: slot must still exist until incumbent starts.
        await expect(stat(fixture.slotDir)).resolves.toBeTruthy()
        hooks?.onStarted?.()
        await vi.waitFor(async () => {
          await expect(stat(fixture.slotDir)).rejects.toThrow()
        })
        triggerStop?.()
        return 0
      }
    })

    expect(exitCode).toBe(0)
    expect(runCount).toBe(2)
    expect(brakeWrites).toHaveLength(0)

    const record = await readOrcadActivationRecord({ conn, host, remoteHome: userDataPath })
    expect(record.active).toBeNull()

    const notice = parseOrcadUpdateFailureNotice(
      await readFile(orcadUpdateNoticePath(userDataPath), 'utf8')
    )
    expect(notice?.failurePhase).toBe('install')
    expect(notice?.targetVersion).toBe('1.4.300')
    expect(notice?.message).toContain('rolled back')
    // Post-rollback GC retires the rejected candidate slot once the activation fence releases.
    await expect(stat(fixture.slotDir)).rejects.toThrow()
  })

  it('treats operator stop during candidate wait as interruption without rollback notice', async () => {
    const root = await makeTempDir('orca-cutover-interrupt-')
    const userDataPath = join(root, 'profile')
    await mkdir(userDataPath, { recursive: true })
    const fixture = await createTarballAndCandidateSlot(root, userDataPath)

    await writeFile(
      orcadPendingActivationPath(userDataPath),
      JSON.stringify({
        schemaVersion: 1,
        candidateVersion: fixture.candidateVersion,
        candidateAppVersion: fixture.candidateAppVersion,
        buildHash: fixture.buildHash,
        fromVersion: '1.4.290',
        requestedAt: FIXED_ISO,
        incumbentPid: process.pid
      })
    )

    const conn = createLocalOrcadHostTransport()
    const host = getRemoteHostPlatform('linux-x64')
    let stopped = false

    const result = await executeSupervisedOrcadCutover({
      appRoot: fixture.appRoot,
      userDataPath,
      args: { supervise: true, noPairing: true },
      baseEnv: {},
      exitCode: 0,
      isStopped: () => stopped,
      conn,
      host,
      readinessTimeoutMs: 5_000,
      log: () => undefined,
      spawnChild: () =>
        makeFakeChild((child) => {
          stopped = true
          child.kill()
        })
    })

    expect(result.kind).toBe('interrupted')
    await expect(readFile(orcadUpdateNoticePath(userDataPath), 'utf8')).rejects.toThrow()
  })

  it('handles candidate exiting during commit without hanging and clears stale pending intent on stop or pid mismatch', async () => {
    const root = await makeTempDir('orca-cutover-handoff-')
    const userDataPath = join(root, 'profile')
    await mkdir(userDataPath, { recursive: true })
    const fixture = await createTarballAndCandidateSlot(root, userDataPath)
    const conn = createLocalOrcadHostTransport()
    const host = getRemoteHostPlatform('linux-x64')
    const writeIntent = (incumbentPid: number) =>
      writeFile(
        orcadPendingActivationPath(userDataPath),
        JSON.stringify({
          schemaVersion: 1,
          candidateVersion: fixture.candidateVersion,
          candidateAppVersion: fixture.candidateAppVersion,
          buildHash: fixture.buildHash,
          fromVersion: '1.4.290',
          requestedAt: FIXED_ISO,
          incumbentPid
        })
      )

    // Operator stop before cutover removes stale pending activation intent.
    await writeIntent(process.pid)
    const stoppedResult = await executeSupervisedOrcadCutover({
      appRoot: fixture.appRoot,
      userDataPath,
      args: { supervise: true, noPairing: true },
      baseEnv: {},
      exitCode: 0,
      childPid: process.pid,
      isStopped: () => true,
      conn,
      host,
      log: () => undefined
    })
    expect(stoppedResult.kind).toBe('interrupted')
    await expect(readFile(orcadPendingActivationPath(userDataPath), 'utf8')).rejects.toThrow()

    // Standby child exiting with code 3 must preserve another live server's pending activation intent.
    await writeIntent(process.pid)
    const standbyResult = await executeSupervisedOrcadCutover({
      appRoot: fixture.appRoot,
      userDataPath,
      args: { supervise: true, noPairing: true },
      baseEnv: {},
      exitCode: SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE,
      childPid: process.pid + 1,
      isStopped: () => false,
      conn,
      host,
      log: () => undefined
    })
    expect(standbyResult.kind).toBe('none')
    await expect(readFile(orcadPendingActivationPath(userDataPath), 'utf8')).resolves.toContain(
      fixture.candidateVersion
    )

    // Mismatched childPid while incumbentPid is still alive also preserves the pending intent.
    const liveMismatch = await executeSupervisedOrcadCutover({
      appRoot: fixture.appRoot,
      userDataPath,
      args: { supervise: true, noPairing: true },
      baseEnv: {},
      exitCode: 0,
      childPid: process.pid + 1,
      isStopped: () => false,
      conn,
      host,
      log: () => undefined
    })
    expect(liveMismatch.kind).toBe('none')
    await expect(readFile(orcadPendingActivationPath(userDataPath), 'utf8')).resolves.toContain(
      fixture.candidateVersion
    )

    // Mismatched incumbentPid for a dead process ignores and deletes stale pending activation intent.
    await writeIntent(999999)
    const mismatchResult = await executeSupervisedOrcadCutover({
      appRoot: fixture.appRoot,
      userDataPath,
      args: { supervise: true, noPairing: true },
      baseEnv: {},
      exitCode: 0,
      childPid: process.pid,
      isStopped: () => false,
      conn,
      host,
      log: () => undefined
    })
    expect(mismatchResult.kind).toBe('none')
    await expect(readFile(orcadPendingActivationPath(userDataPath), 'utf8')).rejects.toThrow()

    // Early stop / already-exited candidate before wait listeners attach does not throw ReferenceError.
    const preStopped = await spawnAndJudgeForegroundCandidate({
      spec: { program: process.execPath, args: [] },
      spawnChild: () => makeFakeChild(() => undefined),
      expected: { buildHash: fixture.buildHash, fullVersion: fixture.candidateVersion },
      timeoutMs: 5_000,
      isStopped: () => true
    })
    expect(preStopped.outcome).toBe('interrupted')
    expect(currentServeChild()).toBeNull()

    const preExited = await spawnAndJudgeForegroundCandidate({
      spec: { program: process.execPath, args: [] },
      spawnChild: () => {
        const child = makeFakeChild(() => undefined)
        Object.defineProperty(child, 'exitCode', { value: 17, writable: true })
        return child
      },
      expected: { buildHash: fixture.buildHash, fullVersion: fixture.candidateVersion },
      timeoutMs: 5_000,
      isStopped: () => false
    })
    expect(preExited.outcome).toBe('rejected')
    expect(currentServeChild()).toBeNull()

    // Candidate exiting right after readiness (during commit/fence release) must not hang runChild(),
    // and post-commit GC must settle before cutover returns so no background runtime lock races teardown.
    const staleSlotDir = join(userDataPath, '.orca-remote', 'orcad-0.1.0+deadbeef0000')
    await mkdir(staleSlotDir, { recursive: true })
    await writeFile(join(staleSlotDir, '.install-complete'), 'ok\n')
    await writeIntent(process.pid)
    const activatedResult = await executeSupervisedOrcadCutover({
      appRoot: fixture.appRoot,
      userDataPath,
      args: { supervise: true, noPairing: true },
      baseEnv: {},
      exitCode: 0,
      childPid: process.pid,
      isStopped: () => false,
      conn,
      host,
      readinessTimeoutMs: 5_000,
      log: () => undefined,
      spawnChild: () =>
        makeFakeChild((child) => {
          child.emit('message', {
            type: ORCAD_SUPERVISOR_READY_MESSAGE_TYPE,
            readiness: makeReadiness(fixture.buildHash, fixture.candidateVersion, true)
          })
          // Crash immediately while commitActivatedOrcadSlot / fence release are awaiting.
          setTimeout(() => {
            Object.defineProperty(child, 'exitCode', { value: 42, writable: true })
            child.emit('exit', 42, null)
          }, 5)
        })
    })
    expect(activatedResult.kind).toBe('activated')
    await expect(stat(staleSlotDir)).rejects.toThrow()
    if (activatedResult.kind === 'activated') {
      await expect(activatedResult.runChild()).resolves.toBe(42)
    }
  })

  it('retries temporary pending activation recovery until the fence clears instead of exiting 0', async () => {
    const root = await makeTempDir('orca-pending-recovery-')
    const userDataPath = join(root, 'profile')
    await mkdir(userDataPath, { recursive: true })
    const fixture = await createTarballAndCandidateSlot(root, userDataPath)
    const conn = createLocalOrcadHostTransport()
    const host = getRemoteHostPlatform('linux-x64')

    // Create a fresh activation fence + transaction (simulating a supervisor crash mid-activation).
    const txDir = join(userDataPath, '.orca-remote', '.orcad-activation-transaction')
    const lockDir = join(txDir, RELAY_INSTALL_LOCK_NAME)
    await mkdir(lockDir, { recursive: true })
    await writeOrcadActivationTransaction(
      { conn, host, remoteHome: userDataPath },
      createOrcadActivationTransaction({
        transactionId: randomUUID(),
        candidateVersion: fixture.candidateVersion,
        appVersion: fixture.candidateAppVersion,
        recordBefore: await readOrcadActivationRecord({ conn, host, remoteHome: userDataPath }),
        snapshotDirName: 'snap-none',
        now: FIXED_DATE
      })
    )

    // Real recovery returns 'pending' (not 'fenced') while the fence is still fresh.
    const logs: string[] = []
    const pendingState = await recoverInterruptedSupervisorActivation({
      appRoot: fixture.appRoot,
      userDataPath,
      conn,
      host,
      log: (line) => logs.push(line)
    })
    expect(pendingState, logs.join('\n')).toBe('pending')

    // superviseServeService retries prepareStart on 'pending' and brings the server up once cleared.
    let prepareCalls = 0
    let runCalls = 0
    let triggerStop: (() => void) | null = null
    const sleepDelays: number[] = []
    const exitCode = await superviseServeService({
      userDataPath,
      executable: process.execPath,
      appRoot: fixture.appRoot,
      force: false,
      readInstallEvidence: async () => ({ kind: 'clear' }),
      buildIdentity: () => 'test-build',
      readBrake: () => null,
      writeBrake: () => undefined,
      clearBrake: () => undefined,
      setTimer: (cb, ms) => {
        sleepDelays.push(ms)
        queueMicrotask(cb)
        return () => undefined
      },
      onStopSignal: (listener) => {
        triggerStop = listener
        return () => undefined
      },
      log: () => undefined,
      orcadUpdate: {
        prepareStart: async () => {
          prepareCalls += 1
          return prepareCalls < 3 ? 'pending' : 'ready'
        },
        handlePendingActivation: async () => ({ kind: 'none' })
      },
      runOnce: async () => {
        runCalls += 1
        triggerStop?.()
        return 0
      }
    })
    expect(exitCode).toBe(0)
    expect(prepareCalls).toBe(3)
    expect(sleepDelays).toHaveLength(2)
    expect(runCalls).toBe(1)
  })

  it('resets crash-brake history on activated cutover and keeps it on rollback retry', async () => {
    let triggerStop: (() => void) | null = null
    let clearBrakeCalls = 0
    let cutoverAttempt = 0
    const priorBrake = {
      schemaVersion: 1 as const,
      build: 'test-build',
      failures: [1_000, 2_000, 3_000, 4_000],
      gaveUp: null
    }
    const exitCode = await superviseServeService({
      executable: process.execPath,
      appRoot: '/tmp/app',
      userDataPath: '/tmp/profile',
      force: false,
      readInstallEvidence: async () => ({ kind: 'clear' }),
      buildIdentity: () => 'test-build',
      readBrake: () => priorBrake,
      writeBrake: () => undefined,
      clearBrake: () => {
        clearBrakeCalls += 1
      },
      setTimer: (cb) => {
        queueMicrotask(cb)
        return () => undefined
      },
      onStopSignal: (listener) => {
        triggerStop = listener
        return () => undefined
      },
      log: () => undefined,
      orcadUpdate: {
        prepareStart: async () => 'ready',
        handlePendingActivation: async () => {
          cutoverAttempt += 1
          if (cutoverAttempt === 1) {
            return { kind: 'rolled-back' }
          }
          if (cutoverAttempt === 2) {
            return {
              kind: 'activated',
              runChild: async () => {
                triggerStop?.()
                return 0
              }
            }
          }
          return { kind: 'none' }
        }
      },
      runOnce: async () => 0
    })
    expect(exitCode).toBe(0)
    expect(cutoverAttempt).toBe(2)
    // Rollback (attempt 1) preserves brake history; activated cutover (attempt 2) clears it once.
    expect(clearBrakeCalls).toBe(1)
  })

  it('registers every runtime src/main import from serve/updates in CLI_MAIN_ENTRY_NAMES and asarUnpack', async () => {
    const repoRoot = resolve(__dirname, '../../../../..')
    const updatesDir = __dirname
    const cliMainEntriesSource = await readFile(
      join(repoRoot, 'config/build-plugins/cli-main-entry-names.ts'),
      'utf8'
    )
    const builderConfig = await readFile(
      join(repoRoot, 'config/electron-builder.config.cjs'),
      'utf8'
    )
    const files = (await readdir(updatesDir)).filter(
      (name) => name.endsWith('.ts') && !name.endsWith('.test.ts')
    )
    const runtimeImportPattern =
      /^import\s+(?!type\b)(?:[^'"]*?\s+from\s+)?['"]\.\.\/\.\.\/\.\.\/\.\.\/main\/([^'"]+)['"]/gmu
    const importedMainEntries = new Set<string>()
    for (const file of files) {
      const source = await readFile(join(updatesDir, file), 'utf8')
      for (const match of source.matchAll(runtimeImportPattern)) {
        const entry = match[1]
        if (entry) {
          importedMainEntries.add(entry)
        }
      }
    }
    expect(importedMainEntries.size).toBeGreaterThan(0)
    for (const entry of importedMainEntries) {
      expect(cliMainEntriesSource).toContain(`'${entry}'`)
      expect(builderConfig).toContain(`'out/main/${entry}.js'`)
    }
  })

  it('restarts the rolled-back incumbent before running post-rollback GC and cancels in-flight GC on stop', async () => {
    let triggerStop: (() => void) | null = null
    const events: string[] = []
    let gcAborted = false
    let runCount = 0
    const exitCode = await superviseServeService({
      executable: process.execPath,
      appRoot: '/tmp/app',
      userDataPath: '/tmp/profile',
      force: false,
      readInstallEvidence: async () => ({ kind: 'clear' }),
      buildIdentity: () => 'test-build',
      readBrake: () => null,
      writeBrake: () => undefined,
      clearBrake: () => undefined,
      setTimer: (cb) => {
        queueMicrotask(cb)
        return () => undefined
      },
      onStopSignal: (listener) => {
        triggerStop = listener
        return () => undefined
      },
      log: () => undefined,
      orcadUpdate: {
        prepareStart: async () => 'ready',
        handlePendingActivation: async () => {
          if (runCount === 1) {
            events.push('rollback-returned')
            return {
              kind: 'rolled-back',
              runPostRollbackGc: (signal) =>
                new Promise<void>((resolve) => {
                  events.push('gc-started')
                  signal?.addEventListener(
                    'abort',
                    () => {
                      gcAborted = true
                      events.push('gc-aborted')
                      resolve()
                    },
                    { once: true }
                  )
                })
            }
          }
          return { kind: 'none' }
        }
      },
      runOnce: async (hooks) => {
        runCount += 1
        if (runCount === 1) {
          events.push('incumbent-1-exit')
          return 0
        }
        // Incumbent restart must begin before post-rollback GC starts, even when GC never settles.
        events.push('incumbent-2-starting')
        expect(events).not.toContain('gc-started')
        hooks?.onStarted?.()
        await vi.waitFor(() => {
          expect(events).toContain('gc-started')
        })
        triggerStop?.()
        return 0
      }
    })
    expect(exitCode).toBe(0)
    expect(events).toEqual([
      'incumbent-1-exit',
      'rollback-returned',
      'incumbent-2-starting',
      'gc-started',
      'gc-aborted'
    ])
    expect(gcAborted).toBe(true)
  })

  it('does not statically import supervisor update modules on normal CLI launch paths', async () => {
    const repoRoot = resolve(__dirname, '../../../../..')
    const cliEntryFiles = [
      'src/cli/runtime/launch.ts',
      'src/cli/runtime/serve/startup/serve-orcad-launch.ts',
      'src/cli/runtime/serve/supervision/serve-supervised-service.ts'
    ]
    const staticValueImportPattern = /^import\s+(?!type\b)(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gmu
    const forbiddenSegments = [
      'serve-orcad-update-controller',
      'serve-orcad-slot-selection',
      'serve-orcad-activation',
      'serve-orcad-candidate-launch',
      'serve-orcad-cutover-settlement',
      'orcad-serve-update-runtime'
    ]
    for (const relPath of cliEntryFiles) {
      const source = await readFile(join(repoRoot, relPath), 'utf8')
      for (const match of source.matchAll(staticValueImportPattern)) {
        const specifier = match[1] ?? ''
        for (const forbidden of forbiddenSegments) {
          expect(specifier, `${relPath} statically imports ${specifier}`).not.toContain(forbidden)
        }
      }
    }
  })
})
