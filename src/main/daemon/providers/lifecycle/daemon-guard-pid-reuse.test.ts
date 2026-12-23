import { spawn, type ChildProcess } from 'node:child_process'
import { rmdirSync, rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as processInspection from '../../endpoint/identity/daemon-process-inspection'
import {
  SHORT_DAEMON_SOCKET_DIR_PREFIX,
  shortDaemonSocketDir
} from '../../endpoint/publication/daemon-socket-endpoint-path'
import * as endpointAdoption from '../../launch/daemon-endpoint-adoption'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import { clearDaemonExitRecords } from '../../launch/daemon-exit-record'
import * as launchedChild from '../../launch/daemon-launched-child'
import { createOutOfProcessLauncher } from '../../launch/daemon-out-of-process-launcher'
import { cleanupDaemonForProtocol } from '../../launch/daemon-protocol-cleanup'
import { DaemonSpawner, getDaemonSocketPath, getDaemonTokenPath } from '../../launch/daemon-spawner'
import * as daemonLifecycleEvent from '../../observability/daemon-lifecycle-event'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  createCurrentDaemonRespawnHandler,
  createRestartCleanupHooks,
  getKnownGuardOwner,
  noteDaemonIncarnationObservedLive,
  noteDaemonIncarnationProvenStopped,
  noteDaemonIncarnationRetiredByRestart,
  noteDaemonUnprovenLiveOwner
} from './daemon-current-adapter'
import { createRestartIncumbentReplacedHandler } from './daemon-restart-teardown'

const adopted = { pid: 2_147_483_647, startedAtMs: 1_000, launchNonce: 'adopted-A' }
const UNRELATED_COMMAND_LINE = '/usr/bin/vim notes.txt'

let dir: string
let freshChild: ChildProcess
let launchSpy: ReturnType<typeof vi.spyOn>
let refusedSpy: ReturnType<typeof vi.spyOn>

/** The adopted daemon exited cleanly (no socket, no PID file) and `commandLine` now runs under its PID. */
function occupyAdoptedPid(commandLine: string | null, startedAtMs: number | null = 900_000): void {
  const inspectable = commandLine !== null
  vi.spyOn(process, 'kill').mockImplementation(() => true)
  vi.spyOn(processInspection, 'readProcessCommandLine').mockResolvedValue(commandLine ?? undefined)
  vi.spyOn(processInspection, 'readMacosProcessStartedAtMs').mockResolvedValue(startedAtMs)
  vi.spyOn(processInspection, 'readLinuxProcessStartedAtMs').mockResolvedValue(startedAtMs)
  vi.spyOn(processInspection, 'readLinuxStat').mockResolvedValue(
    inspectable ? { status: 'present', value: '' } : { status: 'unavailable' }
  )
  vi.spyOn(processInspection, 'queryWindowsProcess').mockResolvedValue(
    inspectable ? { status: 'present', commandLine, startedAtMs } : { status: 'unavailable' }
  )
}

function createSpawnerThatAdoptedTheDaemon(): DaemonSpawner {
  const spawner = new DaemonSpawner({ runtimeDir: dir, launcher: createOutOfProcessLauncher(dir) })
  noteDaemonIncarnationObservedLive(spawner, adopted)
  return spawner
}

/** Advance the fake clock while yielding to the real event loop, where the fs and socket probes complete. */
async function onFakeClock<T>(work: Promise<T>): Promise<T> {
  let pending = true
  const tracked = work.finally(() => {
    pending = false
  })
  tracked.catch(() => {})
  while (pending) {
    await vi.advanceTimersByTimeAsync(100)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return tracked
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-guard-pid-reuse-'))
  freshChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], {
    stdio: 'ignore',
    windowsHide: true
  })
  const fresh = { pid: freshChild.pid!, startedAtMs: 9_000, launchNonce: 'fresh-B' }
  launchSpy = vi
    .spyOn(launchedChild, 'launchDaemonChild')
    .mockResolvedValue({ child: freshChild, identity: fresh })
  vi.spyOn(endpointAdoption, 'holdDaemonAdoptionLease').mockImplementation(async (handle) => {
    if (typeof handle === 'function') {
      throw new Error('unexpected adoption of a dead endpoint')
    }
    return handle
  })
  refusedSpy = vi
    .spyOn(daemonLifecycleEvent, 'trackDaemonRespawnRefused')
    .mockImplementation(() => {})
  vi.spyOn(daemonLifecycleEvent, 'trackDaemonRetired').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  clearDaemonExitRecords()
  if (freshChild.exitCode === null && freshChild.signalCode === null) {
    const exited = new Promise<void>((resolve) => freshChild.once('exit', () => resolve()))
    freshChild.kill('SIGKILL')
    await exited
  }
  const socketPath = getDaemonSocketPath(dir)
  const uid = process.getuid?.()
  if (
    process.platform !== 'win32' &&
    uid !== undefined &&
    socketPath.startsWith(`${SHORT_DAEMON_SOCKET_DIR_PREFIX}${uid}/`) &&
    dirname(socketPath) === shortDaemonSocketDir(dir, uid)
  ) {
    rmSync(socketPath, { force: true })
    try {
      rmdirSync(dirname(socketPath))
    } catch {
      // The relocated socket dir may never have been created.
    }
  }
  await rm(dir, { recursive: true, force: true })
})

it('respawns after an unrelated process takes the exited daemon PID', async () => {
  occupyAdoptedPid(UNRELATED_COMMAND_LINE)
  const spawner = createSpawnerThatAdoptedTheDaemon()
  const respawn = createCurrentDaemonRespawnHandler(spawner, () => adopted)

  await onFakeClock(respawn('daemon_died'))

  expect(launchSpy).toHaveBeenCalledTimes(1)
  expect(refusedSpy).not.toHaveBeenCalled()
})

it('lets manual Restart relaunch past the recycled PID', async () => {
  occupyAdoptedPid(UNRELATED_COMMAND_LINE)
  const spawner = createSpawnerThatAdoptedTheDaemon()
  let expectedStopped = 0
  const onExpectedStopped = (): void => {
    expectedStopped++
  }

  const cleanup = await onFakeClock(
    cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, adopted, {
      waitForProcessExit: true,
      ...createRestartCleanupHooks(spawner, adopted, onExpectedStopped)
    })
  )
  expect(cleanup.cleaned).toBe(false)
  spawner.resetHandle()
  await onFakeClock(
    spawner.ensureRunning(undefined, adopted, () => false, {
      restartOwnerStopped: cleanup.cleaned,
      knownOwner: getKnownGuardOwner(spawner, adopted),
      getKnownOwner: () => getKnownGuardOwner(spawner, adopted),
      onIncumbentReplaced: createRestartIncumbentReplacedHandler({
        expectedOwner: adopted,
        retireIncarnation: (id, opts) => noteDaemonIncarnationRetiredByRestart(spawner, id, opts),
        markProvenStopped: (id) => noteDaemonIncarnationProvenStopped(spawner, id),
        onUnprovenLiveOwner: (id) => noteDaemonUnprovenLiveOwner(spawner, id),
        onExpectedStopped
      })
    })
  )

  expect(launchSpy).toHaveBeenCalledTimes(1)
  expect(expectedStopped).toBe(1)
})

it('delays, but never wedges, on an owner it cannot inspect', async () => {
  occupyAdoptedPid(null)
  const spawner = createSpawnerThatAdoptedTheDaemon()
  const respawn = createCurrentDaemonRespawnHandler(spawner, () => adopted)

  const recovery = respawn('daemon_died')
  await vi.advanceTimersByTimeAsync(4_000)
  expect(launchSpy).not.toHaveBeenCalled()
  await onFakeClock(recovery)

  expect(launchSpy).toHaveBeenCalledTimes(1)
})

it('still refuses while the daemon itself holds the PID, reporting the refusal once', async () => {
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = getDaemonTokenPath(dir)
  occupyAdoptedPid(
    `orca-terminal-host --socket ${socketPath} --token ${tokenPath} --launch-nonce ${adopted.launchNonce}`,
    adopted.startedAtMs
  )
  const spawner = createSpawnerThatAdoptedTheDaemon()
  const respawn = createCurrentDaemonRespawnHandler(spawner, () => adopted)

  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(onFakeClock(respawn('daemon_died'))).rejects.toBeInstanceOf(
      DaemonEndpointOwnershipError
    )
  }

  expect(launchSpy).not.toHaveBeenCalled()
  expect(refusedSpy.mock.calls).toEqual([['owner_unconfirmed']])
})
