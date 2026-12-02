import { fork, spawn, type ChildProcess } from 'node:child_process'
import { constants as fsConstants, writeFileSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import {
  createWatcherCanaryDirectory,
  removeWatcherCanaryDirectory
} from './parcel-watcher-canary-directory'
import { reserveWatcherChild, WatcherChildCapacityError } from './parcel-watcher-child-registry'
import {
  registerWatcherChildPhysicalExit,
  wasWatcherChildSignalled
} from './parcel-watcher-child-termination'
import { isBunCompiledExecutable } from '../../../../../shared/runtime/bun-compiled-executable'
import type { WatcherToHostMessage } from '../parcel-watcher-process-protocol'
import { trackRustNativeDaemonLaunch } from '../../../../telemetry/rust-native-daemon-telemetry'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot,
  resolveEntryScriptDir,
  type WorkerEntryLayout
} from '../../../../worker-threads/worker-thread-entry-path'

export type LaunchedWatcherChild = {
  child: ChildProcess
  canaryDir: string | null
}

let probedRustSidecarPath: string | null = null
let rustSidecarProbePromise: Promise<string | null> | null = null
let rustSidecarDisabledAfterFailure = false

export function resetRustSidecarStateForTest(): void {
  rustSidecarDisabledAfterFailure = false
}

function isRustSidecarEnabled(): boolean {
  return process.env.ORCA_USE_RUST_WATCHER !== '0'
}

export function rustSidecarCandidates(
  layout: WorkerEntryLayout = currentWorkerEntryLayout(__dirname)
): string[] {
  const binName = process.platform === 'win32' ? 'orca-sidecar.exe' : 'orca-sidecar'
  const execDir = dirname(process.execPath)
  // Electron's argv[1] is a user argument, not a script: only plain-Node hosts (orcad) get a script dir.
  const scriptDir = resolveEntryScriptDir()
  // Never resolve relative to process.cwd(): a cloned repo could plant native/orca-sidecar/... and run at startup.
  const checkoutRoot = resolveDevCheckoutRoot(layout)
  const devCandidates = checkoutRoot
    ? [
        join(checkoutRoot, 'native/orca-sidecar/.build', process.arch, binName),
        join(checkoutRoot, 'native/orca-sidecar/target/release', binName)
      ]
    : []
  return [
    ...(layout.resourcesPath ? [join(layout.resourcesPath, 'bin', binName)] : []),
    ...(scriptDir ? [join(scriptDir, 'bin', binName), join(scriptDir, binName)] : []),
    join(execDir, 'bin', binName),
    join(execDir, binName),
    ...devCandidates
  ]
}

function startRustSidecarProbe(): Promise<string | null> {
  if (rustSidecarProbePromise) {
    return rustSidecarProbePromise
  }
  const mode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
  rustSidecarProbePromise = (async () => {
    for (const candidate of rustSidecarCandidates()) {
      try {
        await access(candidate, mode)
        probedRustSidecarPath = candidate
        return candidate
      } catch {
        // Try next candidate path.
      }
    }
    return null
  })()
  return rustSidecarProbePromise
}

export function awaitRustSidecarProbe(): Promise<string | null> {
  if (!isRustSidecarEnabled() || rustSidecarDisabledAfterFailure) {
    return Promise.resolve(null)
  }
  if (process.env.ORCA_SIDECAR_BIN) {
    return Promise.resolve(process.env.ORCA_SIDECAR_BIN)
  }
  return startRustSidecarProbe()
}

if (isRustSidecarEnabled()) {
  void startRustSidecarProbe()
}

function resolveRustSidecarPath(allowRustSidecar: boolean): string | null {
  if (!allowRustSidecar || !isRustSidecarEnabled() || rustSidecarDisabledAfterFailure) {
    return null
  }
  if (process.env.ORCA_SIDECAR_BIN) {
    return process.env.ORCA_SIDECAR_BIN
  }
  startRustSidecarProbe()
  return probedRustSidecarPath
}

function forkNodeWatcherChild(entryPath: string, canaryDir: string | null): ChildProcess {
  return fork(entryPath, [], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      ...(isBunCompiledExecutable() ? { BUN_BE_BUN: '1' } : {}),
      ...(canaryDir ? { ORCA_WATCHER_CANARY_DIR: canaryDir } : {})
    },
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
            ...(canaryDir ? { ORCA_WATCHER_CANARY_DIR: canaryDir } : {})
          },
          ...(process.platform === 'win32' ? { windowsHide: true } : {})
        })
        trackRustNativeDaemonLaunch({ daemon: 'file_watcher', outcome: 'launched', reason: 'ok' })
      } catch (spawnError) {
        console.error(
          '[parcel-watcher-process] failed to spawn orca-sidecar, falling back to Node:',
          spawnError
        )
        rustSidecarDisabledAfterFailure = true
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
        : rustSidecarDisabledAfterFailure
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
  let stdoutLines: ReturnType<typeof createInterface> | null = null
  if (sidecarPath && child.stdout) {
    stdoutLines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    stdoutLines.on('line', (line) => {
      if (!line) {
        return
      }
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orca-sidecar emits the exact WatcherToHostMessage NDJSON schema.
        onMessage(child, JSON.parse(line) as WatcherToHostMessage)
      } catch (parseError) {
        console.error('[parcel-watcher-process] malformed sidecar stdout line:', parseError)
      }
    })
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
      rustSidecarDisabledAfterFailure = true
    }
    onGone(child)
  })
  // Close readline on 'close' (not 'exit') so final buffered NDJSON messages finish draining first.
  child.once('close', () => {
    stdoutLines?.close()
    stdoutLines = null
    finalizePhysicalExit()
  })
  child.on('exit', (code, signal) => {
    // Any unexpected post-boot crash (not host-signalled teardown) falls back to Node on retry
    // before the supervisor's 3-crash fuse can degrade watching to polling.
    if (sidecarPath && !wasWatcherChildSignalled(child) && (code !== 0 || signal !== null)) {
      rustSidecarDisabledAfterFailure = true
    }
    finalizePhysicalExit()
    onGone(child, code, signal)
  })
  return { child, canaryDir }
}
