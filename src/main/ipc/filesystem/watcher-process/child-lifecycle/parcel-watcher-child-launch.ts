import { fork, spawn, type ChildProcess } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import {
  createWatcherCanaryDirectory,
  removeWatcherCanaryDirectory
} from './parcel-watcher-canary-directory'
import { reserveWatcherChild, WatcherChildCapacityError } from './parcel-watcher-child-registry'
import {
  registerWatcherChildPhysicalExit,
  wasWatcherChildSignalled
} from './parcel-watcher-child-termination'
import {
  isBunAotExecutable,
  isBunStandaloneRuntime
} from '../../../../../shared/runtime/bun-compiled-executable'
import { nodeModeEnv } from '../../../../../shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '../../../../../shared/runtime/orcad-internal-child'
import type { WatcherToHostMessage } from '../parcel-watcher-process-protocol'
import { trackRustNativeDaemonLaunch } from '../../../../telemetry/rust-native-daemon-telemetry'
import {
  awaitRustSidecarProbe,
  disableRustSidecarAfterFailure,
  isRustSidecarDisabledAfterFailure,
  isRustSidecarEnabled,
  resetRustSidecarStateForTest,
  resolveRustSidecarPath,
  rustSidecarCandidates,
  startRustSidecarProbe,
  waitForRustSidecarBeforeLaunch
} from './rust-sidecar-discovery'

// Only the watcher prewarms discovery. Other clients can load before app setup.
if (isRustSidecarEnabled()) {
  void startRustSidecarProbe()
}

export {
  awaitRustSidecarProbe,
  resetRustSidecarStateForTest,
  rustSidecarCandidates,
  waitForRustSidecarBeforeLaunch
}

export type LaunchedWatcherChild = {
  child: ChildProcess
  canaryDir: string | null
}

// Planned stall-restart exit code shared with native/orca-sidecar/src/canary.rs and
// parcel-watcher-delivery-canary.ts; supervisor crash fuse bounds repeated restarts.
export const WATCHER_CANARY_STALL_RESTART_EXIT_CODE = 2

function forkNodeWatcherChild(entryPath: string, canaryDir: string | null): ChildProcess {
  const env = nodeModeEnv({
    ...process.env,
    ...(canaryDir ? { ORCA_WATCHER_CANARY_DIR: canaryDir } : {})
  })
  if (isBunAotExecutable()) {
    return spawn(process.execPath, buildOrcaInternalChildArgs('run-script', [entryPath]), {
      cwd: dirname(process.execPath),
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env,
      ...(process.platform === 'win32' ? { windowsHide: true } : {})
    })
  }
  return fork(entryPath, [], {
    cwd: dirname(process.execPath),
    // Cap the nursery like other Node helpers; explicit execArgv also stops inheriting --js-flags/--inspect.
    execArgv: isBunStandaloneRuntime() ? [] : ['--max-semi-space-size=4'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env,
    ...(process.platform === 'win32' ? { windowsHide: true } : {})
  })
}

export function launchWatcherChild(
  entryPath: string,
  currentCanaryDir: string | null,
  onMessage: (child: ChildProcess, message: WatcherToHostMessage) => void,
  onGone: (child: ChildProcess, code?: number | null, signal?: NodeJS.Signals | null) => void,
  allowRustSidecar = true
): LaunchedWatcherChild | null {
  const releaseReservation = reserveWatcherChild()
  if (!releaseReservation) {
    console.error('[parcel-watcher-process] physical watcher child limit reached')
    // Preserve transient capacity errors so callers retry instead of caching the root as unavailable.
    throw new WatcherChildCapacityError()
  }
  let sidecarPath = resolveRustSidecarPath(allowRustSidecar)
  let canaryDir: string | null = null
  let child: ChildProcess | null = null
  try {
    canaryDir = currentCanaryDir ?? createWatcherCanaryDirectory()
    if (sidecarPath) {
      try {
        child = spawn(sidecarPath, ['watch'], {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: {
            ...process.env,
            ...(canaryDir
              ? { ORCA_WATCHER_CANARY_DIR: canaryDir }
              : { ORCA_WATCHER_CANARY_STATUS: 'failed' })
          },
          ...(process.platform === 'win32' ? { windowsHide: true } : {})
        })
        trackRustNativeDaemonLaunch({ daemon: 'file_watcher', outcome: 'launched', reason: 'ok' })
      } catch (spawnError) {
        console.error(
          '[parcel-watcher-process] failed to spawn orca-sidecar, falling back to Node:',
          spawnError
        )
        disableRustSidecarAfterFailure()
        sidecarPath = null
        trackRustNativeDaemonLaunch({
          daemon: 'file_watcher',
          outcome: 'fallback_node',
          reason: 'spawn_error'
        })
      }
    } else {
      const reason = !isRustSidecarEnabled()
        ? 'disabled_env'
        : isRustSidecarDisabledAfterFailure()
          ? 'disabled_after_failure'
          : 'binary_missing'
      trackRustNativeDaemonLaunch({ daemon: 'file_watcher', outcome: 'fallback_node', reason })
    }
    if (!child) {
      child = forkNodeWatcherChild(entryPath, canaryDir)
    }
  } catch (error) {
    releaseReservation()
    removeWatcherCanaryDirectory(canaryDir)
    console.error('[parcel-watcher-process] failed to fork watcher process:', error)
    return null
  }
  // Absorb async pipe errors (e.g. EPIPE when the sidecar exits mid-write) so main never crashes.
  child.stdin?.on('error', () => undefined)
  child.stdout?.on('error', () => undefined)
  child.stderr?.on('error', () => undefined)

  const faultHarnessPidFile = process.env.ORCA_WATCHER_CHILD_PID_FILE
  if (faultHarnessPidFile && child.pid) {
    try {
      // Exclusive creation keeps a leaked harness path from overwriting an existing file.
      writeFileSync(faultHarnessPidFile, String(child.pid), { flag: 'wx' })
    } catch {
      // Fault-injection observability must never affect watcher availability.
    }
  }
  child.stderr?.on('data', (chunk: Buffer) => {
    console.error('[parcel-watcher-process]', String(chunk).trimEnd())
  })
  let stdoutEnded = !sidecarPath || !child.stdout
  let pendingExit: { code: number | null; signal: NodeJS.Signals | null } | null = null
  let exitDrainTimer: ReturnType<typeof setTimeout> | null = null
  let finishStdoutDrain = (): void => undefined
  if (sidecarPath && child.stdout) {
    const decoder = new StringDecoder('utf8')
    let stdoutBuffer = ''
    const emitLine = (rawLine: string): void => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
      if (!line) {
        return
      }
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orca-sidecar emits the exact WatcherToHostMessage NDJSON schema.
        onMessage(child, JSON.parse(line) as WatcherToHostMessage)
      } catch (parseError) {
        console.error('[parcel-watcher-process] malformed sidecar stdout line:', parseError)
      }
    }
    const armDrainFailsafe = (): void => {
      if (exitDrainTimer) {
        clearTimeout(exitDrainTimer)
      }
      exitDrainTimer = setTimeout(finishStdoutDrain, 30_000)
      exitDrainTimer.unref?.()
    }
    // Split strictly on LF rather than readline so U+2028/U+2029 in filenames never break NDJSON frames.
    child.stdout.on('data', (chunk: Buffer) => {
      if (pendingExit) {
        armDrainFailsafe()
      }
      stdoutBuffer += decoder.write(chunk)
      let newlineIndex = stdoutBuffer.indexOf('\n')
      while (newlineIndex !== -1) {
        emitLine(stdoutBuffer.slice(0, newlineIndex))
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1)
        newlineIndex = stdoutBuffer.indexOf('\n')
      }
    })
    finishStdoutDrain = (): void => {
      if (stdoutEnded) {
        return
      }
      stdoutEnded = true
      if (exitDrainTimer) {
        clearTimeout(exitDrainTimer)
        exitDrainTimer = null
      }
      stdoutBuffer += decoder.end()
      if (stdoutBuffer) {
        for (const segment of stdoutBuffer.split('\n')) {
          emitLine(segment)
        }
        stdoutBuffer = ''
      }
      if (pendingExit) {
        const { code, signal } = pendingExit
        pendingExit = null
        finalizePhysicalExit()
        onGone(child, code, signal)
      }
    }
    child.stdout.once('end', finishStdoutDrain)
    child.stdout.once('close', finishStdoutDrain)
  } else {
    child.on('message', (message) => onMessage(child, message as WatcherToHostMessage))
  }
  const signalPhysicalExit = registerWatcherChildPhysicalExit(child)
  let finalized = false
  const finalizePhysicalExit = (): void => {
    if (finalized) {
      return
    }
    finalized = true
    signalPhysicalExit()
    releaseReservation()
  }
  // Recover at disconnect, before a concurrent subscribe can replace the child and lose old roots.
  child.on('disconnect', () => onGone(child))
  child.on('error', () => {
    if (sidecarPath) {
      disableRustSidecarAfterFailure()
    }
    onGone(child)
  })
  child.once('close', () => {
    finishStdoutDrain()
    finalizePhysicalExit()
  })
  child.on('exit', (code, signal) => {
    const isPlannedCanaryRestart =
      signal === null && code === WATCHER_CANARY_STALL_RESTART_EXIT_CODE
    // Any unexpected post-boot crash (not host-signalled teardown or planned canary stall restart)
    // falls back to Node on retry before the supervisor's 3-crash fuse can degrade watching to polling.
    if (
      sidecarPath &&
      !wasWatcherChildSignalled(child) &&
      !isPlannedCanaryRestart &&
      (code !== 0 || signal !== null)
    ) {
      disableRustSidecarAfterFailure()
    }
    // Drain remaining stdout NDJSON frames to EOF before signaling physical exit / triggering recovery
    // so a new subscribe triggered on physical exit cannot replace this child before terminal frames arrive.
    if (sidecarPath && child.stdout && !stdoutEnded) {
      pendingExit = { code, signal }
      child.stdout.resume()
      exitDrainTimer = setTimeout(finishStdoutDrain, 30_000)
      exitDrainTimer.unref?.()
      // Defer physical exit notification until buffered stdout frames are drained if stdout is still open,
      // UNLESS the host explicitly signalled teardown (in which case physical exit must resolve immediately).
      if (wasWatcherChildSignalled(child)) {
        finalizePhysicalExit()
      }
      return
    }
    finalizePhysicalExit()
    onGone(child, code, signal)
  })
  return { child, canaryDir }
}
