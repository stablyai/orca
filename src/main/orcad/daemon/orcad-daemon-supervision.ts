// Detached terminal daemons must outlive orcad; shutting them down here would kill terminals on restart.
import {
  disconnectDaemon,
  daemonOwnsFreshPersistentPtys,
  getDaemonProvider,
  getDaemonSpawner,
  readDaemonPidRecord
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import {
  initDaemonPtyProvider,
  type InitDaemonPtyProviderOptions
} from '../../daemon/providers/lifecycle/daemon-provider-init'
import {
  DaemonEndpointOwnershipError,
  releaseDaemonAdoptionLease
} from '../../daemon/launch/daemon-endpoint-adoption'
import { DegradedDaemonPtyProvider } from '../../daemon/providers/routing/degraded-daemon-pty-provider'
import { WINDOWS_DAEMON_STARTUP_TIMEOUT_MS } from '../../daemon/launch/daemon-startup-timeout'
import { shouldPreserveDaemonWork } from '../../daemon/launch/daemon-hosted-work'
import { resolveTerminalSpawnAdmissionMode } from '../../daemon/admission/terminal-spawn-admission-mode'
import { errorMessage } from '#shared/errors/error-message'
import {
  OrcadTerminalsNotDurableError,
  takeOrcadServeSupervision
} from '../serve-startup/orcad-serve-supervision'

type OrcadDaemonStartup =
  | { state: 'live'; pid: number | null }
  | { state: 'degraded'; reason: string }
  | { state: 'unavailable'; reason: string }

let stopReconnect: (() => Promise<void>) | undefined

function retryPreservedDaemon(connect: (signal: AbortSignal) => Promise<void>): void {
  if (stopReconnect) {
    return
  }
  const controller = new AbortController()
  let pending: Promise<void> | undefined
  let timer: NodeJS.Timeout
  const schedule = (): void => {
    timer = setTimeout(() => {
      pending = connect(controller.signal).then(
        () => {
          if (!controller.signal.aborted) {
            console.info('[orcad] Reconnected to the preserved terminal daemon')
            stopReconnect = undefined
          }
        },
        () => {
          if (!controller.signal.aborted) {
            schedule()
          }
        }
      )
    }, 5_000)
    timer.unref()
  }
  stopReconnect = async () => {
    controller.abort()
    clearTimeout(timer)
    await pending
  }
  schedule()
}

async function reconnectInstalledDaemon(
  provider: DegradedDaemonPtyProvider,
  signal: AbortSignal
): Promise<void> {
  const spawner = getDaemonSpawner()
  if (!spawner || getDaemonProvider() !== provider) {
    return
  }
  const endpoint = await spawner.ensureRunning(signal, undefined, undefined, {
    adoptOnly: true,
    clearHandleOnAdmit: true
  })
  const handle = spawner.getHandle()
  try {
    if (signal.aborted || getDaemonProvider() !== provider) {
      return
    }
    const adapter = provider.getCurrentAdapter()
    adapter.followSocket(endpoint.socketPath)
    await adapter.establishLifecycleLease()
    if (!signal.aborted && getDaemonProvider() === provider) {
      await provider.reconnectCurrentDaemon(!handle?.mode)
    }
  } finally {
    releaseDaemonAdoptionLease(handle)
  }
}

/** Serve without a daemon only when unsupervised; never claim terminal persistence without one. */
export async function startOrcadDaemon(
  platform: NodeJS.Platform = process.platform,
  desktop?: { beforeDaemonSpawn(): Promise<void>; macosLoginSessionWatch: boolean },
  onProgress?: (stage: string) => void
): Promise<OrcadDaemonStartup> {
  // Taken before the daemon launches so neither it nor its terminals pass it on.
  const supervised = takeOrcadServeSupervision()
  // Daemons must survive SSH logout; macOS GUI-session retirement would kill their terminals.
  const policy = {
    beforeDaemonSpawn: desktop?.beforeDaemonSpawn,
    onMacDaemonProgress: desktop?.macosLoginSessionWatch
      ? (stage: string) => onProgress?.(stage)
      : undefined,
    macosLoginSessionWatch: desktop?.macosLoginSessionWatch ?? false,
    preserveUnresponsiveWork: shouldPreserveDaemonWork(true),
    spawnAdmission: resolveTerminalSpawnAdmissionMode(),
    // First Windows execution of uploaded Node/conpty may exceed 10 seconds under antivirus.
    ...(platform === 'win32' ? { startupTimeoutMs: WINDOWS_DAEMON_STARTUP_TIMEOUT_MS } : {})
  }
  const initialize = (options?: InitDaemonPtyProviderOptions, signal?: AbortSignal) =>
    initDaemonPtyProvider(signal, { ...policy, ...options })
  const retryIfPreserved = (error: unknown) => {
    if (
      policy.preserveUnresponsiveWork &&
      error instanceof DaemonEndpointOwnershipError &&
      !error.canceled
    ) {
      const installed = getDaemonProvider()
      retryPreservedDaemon((signal) =>
        installed instanceof DegradedDaemonPtyProvider
          ? reconnectInstalledDaemon(installed, signal)
          : initialize(
              { reconnectPreserved: true, shouldInstall: () => !getDaemonProvider() },
              signal
            )
      )
    }
  }
  try {
    await initialize().catch((error: unknown) => {
      // Retry a cold-start miss once: managed activation refuses daemonless candidates.
      console.warn(`[orcad] The terminal daemon did not start (${errorMessage(error)}); retrying`)
      return initialize({
        onOnlyOlderDaemonsAdopted: supervised
          ? undefined
          : (cause) => {
              console.error(`[orcad] The terminal daemon did not start: ${errorMessage(cause)}`)
              retryIfPreserved(cause)
            }
      })
    })
  } catch (error) {
    const reason = errorMessage(error)
    if (supervised) {
      throw new OrcadTerminalsNotDurableError(reason)
    }
    console.error(
      `[orcad] The terminal daemon did not start: ${reason}\n` +
        '[orcad] Terminals will run in-process and WILL NOT survive an orcad restart.'
    )
    retryIfPreserved(error)
    return { state: 'unavailable', reason }
  } finally {
    // The installed spawner keeps its policy for later restarts.
    onProgress = undefined
  }
  if (!daemonOwnsFreshPersistentPtys()) {
    const reason = 'daemon adopted in degraded mode; fresh terminals run on the local provider'
    console.warn(
      `[orcad] ${reason}. Existing daemon sessions keep working, but new terminals will not ` +
        'survive an orcad restart until the daemon is restarted.'
    )
    return { state: 'degraded', reason }
  }
  return { state: 'live', pid: readDaemonPidRecord()?.pid ?? null }
}

/** Disconnect only: shutdown would kill the daemon and its surviving PTYs. */
export async function stopOrcadDaemon(): Promise<void> {
  await stopReconnect?.()
  stopReconnect = undefined
  await disconnectDaemon()
}
