import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { createHash, randomUUID } from 'node:crypto'
import {
  constants,
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import {
  loadDaemonSocketBindRefusal,
  resolveDaemonUnixSocketPath
} from '../endpoint/publication/daemon-unix-socket-path'
import { DaemonCrashLoopError, DaemonRespawnThrottle } from './daemon-respawn-throttle'
import type {
  DaemonConnectionInfo,
  DaemonEnsureRunningOptions,
  DaemonLauncher,
  DaemonPidFile,
  DaemonProcessHandle,
  DaemonSpawnerOptions
} from './daemon-spawner-types'

export type {
  DaemonConnectionInfo,
  DaemonEnsureRunningOptions,
  DaemonLauncher,
  DaemonPidFile,
  DaemonProcessHandle,
  DaemonSpawnerOptions
}

export class DaemonSpawner {
  private runtimeDir: string
  private launcher: DaemonLauncher
  private handle: DaemonProcessHandle | null = null
  private startingPromise: Promise<DaemonConnectionInfo> | null = null
  private pendingLateShutdown: Promise<void> | null = null
  private shutdownGeneration = 0
  private socketPath: string
  private tokenPath: string
  private pidPath: string
  private respawnThrottle: DaemonRespawnThrottle
  readonly staleDaemonRecycleVersion: string | null

  constructor(opts: DaemonSpawnerOptions) {
    this.runtimeDir = opts.runtimeDir
    this.staleDaemonRecycleVersion = opts.staleDaemonRecycleVersion ?? null
    this.launcher = opts.launcher
    this.respawnThrottle = opts.respawnThrottle ?? new DaemonRespawnThrottle()
    this.socketPath = getDaemonSocketPath(this.runtimeDir)
    this.tokenPath = getDaemonTokenPath(this.runtimeDir)
    this.pidPath = getDaemonPidPath(this.runtimeDir)
  }

  get endpoint(): DaemonConnectionInfo {
    return { socketPath: this.socketPath, tokenPath: this.tokenPath }
  }

  async ensureRunning(
    signal?: AbortSignal,
    restartOwner?: DaemonEndpointIdentity | null,
    isRestartCanceled?: () => boolean,
    options?: DaemonEnsureRunningOptions
  ): Promise<DaemonConnectionInfo> {
    if (!options?.clearHandleOnAdmit && this.handle) {
      return this.endpoint
    }
    if (this.startingPromise) {
      return this.startingPromise
    }

    // Gate every launch path so initial starts and explicit restarts cannot bypass crash-loop throttling.
    const admission = this.respawnThrottle.admit()
    if (!admission.allowed) {
      throw new DaemonCrashLoopError(admission)
    }

    if (options?.clearHandleOnAdmit) {
      this.handle = null
    }

    // A launch nonce prevents detached cleanup from deleting a replacement's PID record.
    const startGeneration = this.shutdownGeneration
    // Publish `startingPromise` BEFORE invoking `launcher(...)` so synchronous reentry joins it.
    const {
      promise: start,
      resolve: resolveStart,
      reject: rejectStart
    } = Promise.withResolvers<DaemonConnectionInfo>()
    this.startingPromise = start

    void (async () => {
      try {
        const launched = await launchAtResolvedSocket(
          this.runtimeDir,
          this.socketPath,
          (socketPath) => {
            this.socketPath = socketPath
            return this.launcher({
              socketPath,
              tokenPath: this.tokenPath,
              pidPath: this.pidPath,
              launchNonce: randomUUID(),
              signal,
              restartOwner,
              isRestartCanceled,
              adoptOnly: options?.adoptOnly,
              replaceReason: options?.replaceReason,
              onIncumbentReplaced: options?.onIncumbentReplaced,
              knownOwner: options?.knownOwner,
              restartOwnerStopped: options?.restartOwnerStopped,
              getKnownOwner: options?.getKnownOwner
            })
          }
        )
        if (this.shutdownGeneration !== startGeneration) {
          launched.releaseAdoptionLease?.()
          const lateShutdown =
            launched.adopted || launched.inheritedSessions ? Promise.resolve() : launched.shutdown()
          this.pendingLateShutdown = lateShutdown
          try {
            await lateShutdown
          } finally {
            if (this.pendingLateShutdown === lateShutdown) {
              this.pendingLateShutdown = null
            }
          }
          throw new Error('Daemon spawner shut down during startup')
        }
        this.handle = launched
        resolveStart(this.endpoint)
      } catch (error) {
        rejectStart(error)
      } finally {
        if (this.startingPromise === start) {
          this.startingPromise = null
        }
      }
    })()
    return start
  }

  /** Waits for any in-flight start to settle without altering shutdown generation or handle state. */
  async waitForIdleStart(): Promise<void> {
    while (this.startingPromise) {
      await this.startingPromise.catch(() => {})
    }
  }

  getHandle(): DaemonProcessHandle | null {
    return this.handle
  }

  getShutdownGeneration(): number {
    return this.shutdownGeneration
  }

  // Forget a dead process so ensureRunning can launch its replacement.
  resetHandle(): void {
    this.handle = null
  }

  /** A successful fork can still crash immediately; only an explicit restart clears the throttle. */
  resetRespawnWindow(): void {
    this.respawnThrottle.reset()
  }

  async shutdown(options?: { ownedOnly?: boolean }): Promise<void> {
    this.shutdownGeneration++
    if (this.startingPromise) {
      await this.startingPromise.catch(() => {})
    }
    try {
      if (this.pendingLateShutdown) {
        await this.pendingLateShutdown
      }
    } finally {
      const handle = this.handle
      this.handle = null
      handle?.releaseAdoptionLease?.()
      if (handle && (!options?.ownedOnly || (!handle.adopted && !handle.inheritedSessions))) {
        await handle.shutdown()
      }
    }
  }
}

export function getDaemonSocketPath(
  runtimeDir: string,
  protocolVersion = PROTOCOL_VERSION
): string {
  // Version the Windows pipe to exclude daemons with incompatible protocols; preserve released hashing for upgrades.
  if (process.platform === 'win32') {
    const suffix = createHash('sha256').update(runtimeDir).digest('hex').slice(0, 12)
    return `\\\\?\\pipe\\orca-terminal-host-v${protocolVersion}-${suffix}`
  }
  return resolveDaemonUnixSocketPath(runtimeDir, `daemon-v${protocolVersion}.sock`)
}

/** A daemon refused its socket records that before exiting; launch once more where it now resolves. */
export async function launchAtResolvedSocket<T>(
  runtimeDir: string,
  socketPath: string,
  launch: (socketPath: string) => Promise<T>
): Promise<T> {
  try {
    return await launch(socketPath)
  } catch (error) {
    await loadDaemonSocketBindRefusal(runtimeDir)
    const resolved = getDaemonSocketPath(runtimeDir)
    if (resolved === socketPath) {
      throw error
    }
    return launch(resolved)
  }
}

export function getDaemonTokenPath(runtimeDir: string, protocolVersion = PROTOCOL_VERSION): string {
  return join(runtimeDir, `daemon-v${protocolVersion}.token`)
}

export function getDaemonPidPath(runtimeDir: string, protocolVersion = PROTOCOL_VERSION): string {
  return join(runtimeDir, `daemon-v${protocolVersion}.pid`)
}

export function serializeDaemonPidFile(pidFile: DaemonPidFile): string {
  return JSON.stringify(pidFile)
}

export function publishDaemonPidFile(pidPath: string, pidFile: DaemonPidFile): void {
  writeFileSync(pidPath, serializeDaemonPidFile(pidFile), { mode: 0o600, flag: 'wx' })
}

/** Avoid released age-only sweeper patterns: a claim may hold the sole copy of a live owner's record. */
export function getDaemonArtifactHoldClaimPath(filePath: string): string {
  return `${filePath}.hold-${process.pid}-${randomUUID()}`
}

export function replaceDaemonPidFile(
  pidPath: string,
  pidFile: DaemonPidFile,
  observed: string | null
): boolean {
  const publish = (contents: string | null): boolean => {
    if (contents !== observed) {
      return false
    }
    try {
      publishDaemonPidFile(pidPath, pidFile)
      return true
    } catch {
      return false
    }
  }
  // A missing record grants no permission to move a concurrent publisher's file.
  return observed === null ? publish(null) : claimAndUnlinkOwnedFile(pidPath, publish)
}

export function unlinkOwnedDaemonPidFile(
  pidPath: string,
  expectedPid: number,
  // Legacy records lack nonces, so their cleanup can only match the PID.
  expectedLaunchNonce: string | null
): boolean {
  return claimAndUnlinkOwnedFile(pidPath, (content) => {
    try {
      const parsed: unknown = JSON.parse(content.trim())
      // Accept legacy integer records so stale ownership cannot block exclusive publication.
      if (typeof parsed === 'number') {
        return (
          expectedLaunchNonce === null &&
          parsed === expectedPid &&
          /^[1-9]\d*$/.test(content.trim())
        )
      }
      if (!parsed || typeof parsed !== 'object') {
        return false
      }
      const record = parsed as { pid?: unknown; launchNonce?: unknown }
      if (record.pid !== expectedPid) {
        return false
      }
      return expectedLaunchNonce === null
        ? record.launchNonce === undefined || record.launchNonce === null
        : record.launchNonce === expectedLaunchNonce
    } catch {
      return false
    }
  })
}

export function unlinkOwnedDaemonTokenFile(tokenPath: string, expectedToken: string): boolean {
  return claimAndUnlinkOwnedFile(tokenPath, (content) => content.trim() === expectedToken)
}

function claimAndUnlinkOwnedFile(
  filePath: string,
  ownsContent: (content: string) => boolean
): boolean {
  const claimedPath = getDaemonArtifactHoldClaimPath(filePath)
  try {
    // Claim this entry before inspection; later canonical replacements must survive cleanup.
    renameSync(filePath, claimedPath)
  } catch {
    return false
  }
  try {
    if (ownsContent(readFileSync(claimedPath, 'utf8'))) {
      unlinkSync(claimedPath)
      return true
    }
  } catch {
    // Preserve ownership evidence when validation fails.
  }

  if (restoreClaimedDaemonArtifact(claimedPath, filePath)) {
    try {
      unlinkSync(claimedPath)
    } catch {
      // A uniquely named unowned claim is safer to leave than overwriting a replacement.
    }
  }
  return false
}

function restoreClaimedDaemonArtifact(
  claimedPath: string,
  canonicalPath: string,
  operations: {
    copyExclusive?: (source: string, target: string) => void
    canonicalExists?: (path: string) => boolean
  } = {}
): boolean {
  const copyExclusive =
    operations.copyExclusive ??
    ((source: string, target: string) => copyFileSync(source, target, constants.COPYFILE_EXCL))
  const canonicalExists = operations.canonicalExists ?? existsSync
  try {
    copyExclusive(claimedPath, canonicalPath)
    return true
  } catch (error) {
    // Failed copies may leave partial files; only EEXIST proves a prior canonical replacement.
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'EEXIST' &&
      canonicalExists(canonicalPath)
    )
  }
}
