import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { CliInstallStatus } from '#shared/cli/cli-install-types'
import { CliInstaller } from '../cli/cli-installer'
import { buildOlderWindowsForwarder } from '../cli/launchers/cli-dev-launcher'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { errorMessage } from '#shared/errors/error-message'
import {
  forgetWslCliRegistration,
  recordWslCliRegistrationInstalled,
  recordWslCliRegistrationRemoved
} from '../cli/wsl/wsl-cli-registration-registry'
import { WslCliInstaller } from '../cli/wsl/wsl-cli-installer'
import {
  deletedDistroWslCliStatus,
  notRunningWslCliStatus,
  unreachableWslCliStatus,
  WslCliUnreachableError
} from '../cli/wsl/wsl-cli-status'
import { runSerializedWslCliRegistrationOperation } from '../cli/wsl/wsl-cli-registration-operation'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { hydrateShellPath, mergePathSegments } from '../shell-environment/hydrate-shell-path'
import { getDefaultWslDistro } from '../wsl/discovery/distro-catalog'
import { hasWslRunningProofSince } from '../wsl/discovery/wsl-background-distro-gate'
import {
  blockedWslDistroForExec,
  mayStartWslExec,
  runAsWslExecUserAct
} from '../wsl/discovery/wsl-background-exec-gate'
import { wslDistroSuspectedStopAt } from '../wsl/discovery/wsl-distro-stop-window'
import { isWslUserActRevokedFor, outsideWslUserAct } from '../wsl/discovery/wsl-user-act-scope'
import {
  isWslDistroRefusal,
  WslDistroStoppedError,
  type BlockedWslDistro
} from '../wsl/filesystem/wsl-unc-access-gate'
import { isWslDistroNotFoundFailure } from '../wsl/discovery/wsl-distro-unsupported'
import { openAppImageRuntimeIdentity } from '../cli/appimage/appimage-runtime-identity'

const APPIMAGE_REPAIR_RETRY_MS = 30_000
const localCliRegistrationQueues = new Map<string, Promise<void>>()

function runLocalCliRegistrationOperation<T>(operation: () => Promise<T>): Promise<T> {
  return runKeyedSerializedOperation(localCliRegistrationQueues, 'local', operation)
}

function resolveStaleAppImageRepairKey(status: CliInstallStatus): string | null {
  if (status.state !== 'stale') {
    return null
  }
  const runtimeIdentity = openAppImageRuntimeIdentity()
  if (!runtimeIdentity) {
    return null
  }
  try {
    const cacheKey = runtimeIdentity.descriptor.cacheKey
    return [status.commandPath, status.launcherPath, runtimeIdentity.appImagePath, cacheKey].join(
      '\0'
    )
  } finally {
    runtimeIdentity.descriptor.close()
  }
}

function normalizeWslCliDistro(args?: { distro?: string | null }): string | undefined {
  return args?.distro?.trim() || undefined
}

function resolveWslCliDistro(args?: { distro?: string | null }): string | null {
  return normalizeWslCliDistro(args) ?? getDefaultWslDistro()
}

function runWslCliRegistrationOperation<T>(
  distro: string | null,
  operation: () => Promise<T>
): Promise<T> {
  return distro ? runSerializedWslCliRegistrationOperation(distro, operation) : operation()
}

/** A distro-wide exec is never a bridge project's path; offline reads as stopped. */
function blockedWslCliStatus({ distro, state }: BlockedWslDistro): CliInstallStatus {
  return notRunningWslCliStatus(distro, state === 'offline' ? 'stopped' : state)
}

async function stoppedWslCliStatus(
  distro: string | null,
  error: unknown
): Promise<CliInstallStatus | null> {
  if (error instanceof WslDistroStoppedError) {
    return notRunningWslCliStatus(error.distro, 'stopped')
  }
  // Check outside the active user act so a mid-act terminate cannot be masked by the act's pass.
  const stopped = await outsideWslUserAct(() => blockedWslDistroForExec(distro, { fresh: true }))
  if (stopped) {
    return blockedWslCliStatus(stopped)
  }
  if (isWslDistroRefusal(error)) {
    // It runs again; the next poll reads it.
    return notRunningWslCliStatus(error.distro, 'unverifiable')
  }
  return null
}

async function verifyNotStoppedAfterMidActStop(
  distro: string | null,
  startedAt: number
): Promise<CliInstallStatus | null> {
  if (!distro) {
    return null
  }
  const suspectedAt = wslDistroSuspectedStopAt(distro)
  if (
    (!isWslUserActRevokedFor(distro) && suspectedAt < startedAt) ||
    (suspectedAt >= startedAt && hasWslRunningProofSince(distro, suspectedAt))
  ) {
    return null
  }
  const stopped = await outsideWslUserAct(() => blockedWslDistroForExec(distro, { fresh: true }))
  return stopped ? blockedWslCliStatus(stopped) : null
}

async function runWslCliMutation(
  distro: string | null,
  action: 'install' | 'remove',
  run: (installer: WslCliInstaller) => Promise<CliInstallStatus>,
  onSuccess?: (status: CliInstallStatus) => Promise<void>
): Promise<CliInstallStatus> {
  const invalidateRegistration = (keepOwnership: boolean): Promise<void> =>
    distro
      ? persistWslCliRegistration(
          () =>
            forgetWslCliRegistration(getCanonicalUserDataPath(), distro, {
              keepOwnership,
              ...(keepOwnership && action === 'install' ? { pendingVerification: true } : {})
            }),
          action
        )
      : Promise.resolve()
  return runWslCliRegistrationOperation(distro, () =>
    runAsWslExecUserAct(
      distro,
      async () => {
        const startedAt = performance.now()
        let guestAttempted = false
        let mutated = false
        let clearRegistration: 'forget' | 'invalidate' | null = null
        let outcome: CliInstallStatus | null = null
        try {
          const status = await run(
            new WslCliInstaller({
              distro,
              canStart: () => {
                guestAttempted = true
                return mayStartWslExec(distro)
              },
              onMutationStart: () => {
                mutated = true
              }
            })
          )
          const stopped = await verifyNotStoppedAfterMidActStop(distro, startedAt)
          if (stopped) {
            clearRegistration = mutated ? 'invalidate' : null
            outcome = stopped
          } else {
            await onSuccess?.(status)
            return status
          }
        } catch (error) {
          if (action === 'remove' && distro && isWslDistroNotFoundFailure(error)) {
            // Nothing is left inside a deleted distro; only Orca's bookkeeping still names it.
            clearRegistration = 'forget'
            outcome = deletedDistroWslCliStatus(distro)
          } else {
            const stopped =
              guestAttempted ||
              isWslDistroRefusal(error) ||
              (distro && isWslUserActRevokedFor(distro))
                ? await stoppedWslCliStatus(distro, error)
                : null
            if (stopped) {
              clearRegistration = mutated ? 'invalidate' : null
              outcome = stopped
            } else {
              if (mutated) {
                await invalidateRegistration(true)
              }
              throw error
            }
          }
        }
        if (clearRegistration) {
          await invalidateRegistration(clearRegistration === 'invalidate')
        }
        return outcome
      },
      { requireLaunch: true }
    )
  )
}

async function persistWslCliRegistration(
  operation: () => Promise<void>,
  action: 'install' | 'remove'
): Promise<void> {
  try {
    await operation()
  } catch (error) {
    // Advisory metadata failure must not invalidate the completed WSL write; startup repair reads authoritative disk state.
    console.warn(
      `[wsl-cli] Failed to persist ${action} registration metadata:`,
      errorMessage(error)
    )
  }
}

async function hydrateLocalShellPathForCli(force = false): Promise<string | undefined> {
  if (process.platform === 'win32') {
    return
  }
  // Match terminal PATH rather than the sparse environment inherited by GUI Electron.
  const hydration = await hydrateShellPath(force ? { force: true } : undefined)
  if (hydration.ok) {
    mergePathSegments(hydration.segments)
  }
  return hydration.rawPath
}

/** Status without the stale-AppImage repair, which would re-register the command. */
export async function readLocalCliInstallStatus(): Promise<CliInstallStatus> {
  const shellPath = await hydrateLocalShellPathForCli()
  return new CliInstaller({ shellPath }).getStatus()
}

export async function removeLocalCliRegistration(): Promise<CliInstallStatus> {
  const shellPath = await hydrateLocalShellPathForCli()
  return runLocalCliRegistrationOperation(() => new CliInstaller({ shellPath }).remove())
}

export function registerCliHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  let staleAppImageRepairAttempt: {
    promise: Promise<CliInstallStatus | null>
    retryAfter: number
  } | null = null

  ipc.handle(
    'cli:getInstallStatus',
    async (_event, args?: { refreshShellPath?: boolean }): Promise<CliInstallStatus> => {
      const shellPath = await hydrateLocalShellPathForCli(args?.refreshShellPath === true)
      const installer = new CliInstaller({ shellPath })
      const status = await installer.getStatus()
      // While PATH is unknown or lacks the folder, one Register writes both the file and PATH.
      if (
        process.platform === 'win32' &&
        status.state === 'stale' &&
        status.pathConfigured === true &&
        status.launcherPath &&
        buildOlderWindowsForwarder(status.launcherPath)
      ) {
        await runLocalCliRegistrationOperation(() =>
          installer.refreshOlderWindowsForwarder(status)
        ).catch((error) =>
          console.warn('[cli] Failed to refresh the older Windows command:', errorMessage(error))
        )
        return installer.getStatus()
      }
      // AppImage updates replace the outer file while managed links can retain the old extracted payload.
      const repairKey = resolveStaleAppImageRepairKey(status)
      if (!repairKey || installer.isAppImageRegistrationOwnedBySibling(status)) {
        return status
      }

      if (!staleAppImageRepairAttempt || Date.now() >= staleAppImageRepairAttempt.retryAfter) {
        const promise = runLocalCliRegistrationOperation(async () => {
          const currentInstaller = new CliInstaller({ shellPath })
          const currentStatus = await currentInstaller.getStatus()
          return resolveStaleAppImageRepairKey(currentStatus) === repairKey &&
            !currentInstaller.isAppImageRegistrationOwnedBySibling(currentStatus)
            ? currentInstaller.install()
            : currentStatus
        }).catch((error) => {
          console.warn('[cli] Failed to repair stale AppImage registration:', errorMessage(error))
          return null
        })
        staleAppImageRepairAttempt = { promise, retryAfter: Number.POSITIVE_INFINITY }
        void promise.then((result) => {
          if (staleAppImageRepairAttempt?.promise !== promise) {
            return
          }
          staleAppImageRepairAttempt = result
            ? null
            : {
                ...staleAppImageRepairAttempt,
                retryAfter: Date.now() + APPIMAGE_REPAIR_RETRY_MS
              }
        })
      }
      return (await staleAppImageRepairAttempt.promise) ?? status
    }
  )

  ipc.handle('cli:install', async (): Promise<CliInstallStatus> => {
    const shellPath = await hydrateLocalShellPathForCli(true)
    return runLocalCliRegistrationOperation(() => new CliInstaller({ shellPath }).install())
  })

  ipc.handle('cli:remove', removeLocalCliRegistration)

  ipc.handle(
    'cli:getWslInstallStatus',
    async (
      _event,
      args?: { distro?: string | null; wakeWslDistro?: boolean }
    ): Promise<CliInstallStatus> => {
      // Keep status reads independent of long repairs; re-polling corrects transient state.
      const distro = resolveWslCliDistro(args)
      const readStatus = async (): Promise<CliInstallStatus> => {
        const startedAt = performance.now()
        // Opening Settings must not start a stopped distro; its refresh button wakes it.
        const blocked = await blockedWslDistroForExec(distro)
        if (blocked) {
          return blockedWslCliStatus(blocked)
        }
        let status: CliInstallStatus
        try {
          status = await new WslCliInstaller({
            distro,
            canStart: () => mayStartWslExec(distro)
          }).getStatus()
        } catch (error) {
          const stopped = await stoppedWslCliStatus(distro, error)
          if (stopped) {
            return stopped
          }
          // Cold/busy distros are retryable Settings states, not raw IPC failures (#29497).
          if (distro && error instanceof WslCliUnreachableError) {
            return unreachableWslCliStatus(distro)
          }
          throw error
        }
        return (await verifyNotStoppedAfterMidActStop(distro, startedAt)) ?? status
      }
      return args?.wakeWslDistro
        ? runAsWslExecUserAct(distro, readStatus, { requireLaunch: true })
        : readStatus()
    }
  )

  ipc.handle(
    'cli:installWsl',
    async (_event, args?: { distro?: string | null }): Promise<CliInstallStatus> => {
      const distro = resolveWslCliDistro(args)
      return runWslCliMutation(
        distro,
        'install',
        (installer) => installer.install(),
        async (status) => {
          if (distro && status.state === 'installed') {
            await persistWslCliRegistration(
              () => recordWslCliRegistrationInstalled(getCanonicalUserDataPath(), distro),
              'install'
            )
          }
        }
      )
    }
  )

  ipc.handle(
    'cli:removeWsl',
    async (_event, args?: { distro?: string | null }): Promise<CliInstallStatus> => {
      const distro = resolveWslCliDistro(args)
      return runWslCliMutation(
        distro,
        'remove',
        (installer) => installer.remove(),
        async (status) => {
          if (distro && status.state === 'not_installed') {
            await persistWslCliRegistration(
              () => recordWslCliRegistrationRemoved(getCanonicalUserDataPath(), distro),
              'remove'
            )
          }
        }
      )
    }
  )
}
