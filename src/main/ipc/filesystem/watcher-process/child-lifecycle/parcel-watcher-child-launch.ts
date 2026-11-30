import { fork, spawn, type ChildProcess } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import {
  createWatcherCanaryDirectory,
  removeWatcherCanaryDirectory
} from './parcel-watcher-canary-directory'
import { reserveWatcherChild, WatcherChildCapacityError } from './parcel-watcher-child-registry'
import { registerWatcherChildPhysicalExit } from './parcel-watcher-child-termination'
import { getWatcherProcessEntryPath } from '../parcel-watcher-entry-path'
import type { WatcherToHostMessage } from '../parcel-watcher-process-protocol'

export type LaunchedWatcherChild = {
  child: ChildProcess
  canaryDir: string | null
}

let probedRustSidecarPath: string | null = null
let rustSidecarProbeStarted = false
let rustSidecarDisabledAfterFailure = false

function isRustSidecarEnabled(): boolean {
  return process.env.ORCA_USE_RUST_WATCHER !== '0'
}

function rustSidecarCandidates(): string[] {
  const binName = process.platform === 'win32' ? 'orca-sidecar.exe' : 'orca-sidecar'
  const resourcesPath =
    'resourcesPath' in process && typeof process.resourcesPath === 'string'
      ? process.resourcesPath
      : null
  return [
    ...(resourcesPath ? [join(resourcesPath, 'bin', binName)] : []),
    resolve(process.cwd(), 'native', 'orca-sidecar', '.build', process.arch, binName),
    resolve(process.cwd(), 'native', 'orca-sidecar', 'target', 'release', binName)
  ]
}

function startRustSidecarProbe(): void {
  if (rustSidecarProbeStarted) {
    return
  }
  rustSidecarProbeStarted = true
  void (async () => {
    for (const candidate of rustSidecarCandidates()) {
      try {
        await access(candidate)
        probedRustSidecarPath = candidate
        return
      } catch {
        // Try next candidate path.
      }
    }
  })()
}

if (isRustSidecarEnabled()) {
  startRustSidecarProbe()
}

function resolveRustSidecarPath(entryPath: string): string | null {
  if (
    !isRustSidecarEnabled() ||
    rustSidecarDisabledAfterFailure ||
    entryPath !== getWatcherProcessEntryPath()
  ) {
    return null
  }
  if (process.env.ORCA_SIDECAR_BIN) {
    return process.env.ORCA_SIDECAR_BIN
  }
  startRustSidecarProbe()
  return probedRustSidecarPath
}

export function launchWatcherChild(
  entryPath: string,
  currentCanaryDir: string | null,
  onMessage: (child: ChildProcess, message: WatcherToHostMessage) => void,
  onGone: (child: ChildProcess, code?: number | null, signal?: NodeJS.Signals | null) => void
): LaunchedWatcherChild | null {
  const releaseReservation = reserveWatcherChild()
  if (!releaseReservation) {
    console.error('[parcel-watcher-process] physical watcher child limit reached')
    // Preserve transient capacity errors so callers retry instead of caching the root as unavailable.
    throw new WatcherChildCapacityError()
  }
  const sidecarPath = resolveRustSidecarPath(entryPath)
  const canaryDir = sidecarPath ? null : (currentCanaryDir ?? createWatcherCanaryDirectory())
  let child: ChildProcess
  try {
    child = sidecarPath
      ? spawn(sidecarPath, ['watch'], {
          stdio: ['pipe', 'pipe', 'pipe'],
          ...(process.platform === 'win32' ? { windowsHide: true } : {})
        })
      : fork(entryPath, [], {
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
            ...(canaryDir ? { ORCA_WATCHER_CANARY_DIR: canaryDir } : {})
          },
          ...(process.platform === 'win32' ? { windowsHide: true } : {})
        })
  } catch (error) {
    releaseReservation()
    removeWatcherCanaryDirectory(canaryDir)
    console.error('[parcel-watcher-process] failed to fork watcher process:', error)
    return null
  }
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
  let sidecarConfirmedHealthy = !sidecarPath
  if (sidecarPath && child.stdout) {
    stdoutLines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    stdoutLines.on('line', (line) => {
      if (!line) {
        return
      }
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orca-sidecar emits the exact WatcherToHostMessage NDJSON schema.
        const parsed = JSON.parse(line) as WatcherToHostMessage
        if (parsed.op === 'delivery-health' && parsed.state === 'healthy') {
          sidecarConfirmedHealthy = true
        }
        onMessage(child, parsed)
      } catch {
        // Ignore partial or malformed lines; exit handler recovers if sidecar dies.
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
    stdoutLines?.close()
    stdoutLines = null
    signalPhysicalExit()
    releaseReservation()
  }
  // Recover at disconnect, before a concurrent subscribe can replace the child and lose old roots.
  child.on('disconnect', () => onGone(child))
  child.on('error', () => {
    if (sidecarPath && !sidecarConfirmedHealthy) {
      rustSidecarDisabledAfterFailure = true
    }
    onGone(child)
  })
  // Spawn failure can emit close without exit; release its physical-process reservation.
  child.once('close', finalizePhysicalExit)
  child.on('exit', (code, signal) => {
    if (sidecarPath && !sidecarConfirmedHealthy && code !== 0) {
      rustSidecarDisabledAfterFailure = true
    }
    finalizePhysicalExit()
    onGone(child, code, signal)
  })
  return { child, canaryDir }
}
