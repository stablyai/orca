import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import {
  cleanupDaemonForProtocol,
  DAEMON_SELF_SHUTDOWN_WAIT_MS,
  DaemonShutdownExitTimeoutError
} from './daemon-protocol-cleanup'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { getDaemonSocketPath } from './daemon-spawner'
import type { DaemonClient } from '../transport/client/daemon-client'

const ENDPOINT_GONE_RECHECK_MS = 500

/**
 * Gone means positively refused or missing on two probes 500 ms apart. A timed-out probe reads
 * 'unknown' and proves nothing, so a daemon slow to answer while it exits is kept.
 */
async function isEndpointGone(socketPath: string): Promise<boolean> {
  if (!endpointIsProvenDead(await probeSocketConnect(socketPath))) {
    return false
  }
  await new Promise((resolve) => setTimeout(resolve, ENDPOINT_GONE_RECHECK_MS))
  return endpointIsProvenDead(await probeSocketConnect(socketPath))
}

/**
 * Stops a stale daemon that refused idle retirement yet runs no terminal or agent: its old code
 * can hold ended agents it never settles, so it would never go idle (#57828). Only the
 * `incumbent` start is stopped (a pid alone can be reused), and only once an app has collected
 * everything those agents printed: unread output, or a daemon that can't say, keeps it for the
 * periodic recheck to try again. The daemon is first asked to retire by itself, and gets a plain
 * shutdown only when it refuses. Pass the app's open `adoptionClient`: a daemon with a second
 * client connected always refuses. It stays connected when the daemon is found busy.
 */
export async function stopStaleDaemonRunningNothing(
  runtimeDir: string,
  incumbent: DaemonEndpointIdentity | null,
  {
    isCanceled,
    adoptionClient,
    onStopAccepted
  }: {
    isCanceled?: () => boolean
    adoptionClient?: DaemonClient
    /** The daemon agreed to stop, so its exit is no crash even if it is never seen to finish. */
    onStopAccepted?: () => void
  } = {}
): Promise<boolean> {
  if (!incumbent || isCanceled?.()) {
    return false
  }
  let endedRelayCount: number | undefined
  let stopAccepted = false
  const acceptStop = (): void => {
    if (!stopAccepted) {
      stopAccepted = true
      onStopAccepted?.()
    }
  }
  let retiringTimedOut = false
  try {
    const result = await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION, incumbent, {
      unlessRunning: true,
      isCanceled,
      onShutdownAcknowledged: acceptStop,
      onShutdownAccepted: acceptStop,
      ...(adoptionClient ? { existingClient: adoptionClient, keepClientOnBusy: true } : {})
    })
    retiringTimedOut = result.idleOutcome === 'retiring-timeout'
    if (!result.cleaned && !retiringTimedOut) {
      return false
    }
    endedRelayCount = result.endedRelayCount
  } catch (error) {
    if (!(error instanceof DaemonShutdownExitTimeoutError)) {
      return false
    }
    // Shutdown was sent, so the daemon may still be exiting: look again before giving up on it.
    if (!(await isEndpointGone(getDaemonSocketPath(runtimeDir, PROTOCOL_VERSION)))) {
      console.warn(
        `[daemon] Shutdown sent to stale daemon, but it did not exit within ${DAEMON_SELF_SHUTDOWN_WAIT_MS / 1000} s`
      )
      return false
    }
    endedRelayCount = error.endedRelayCount
  }
  if (retiringTimedOut) {
    // It closed its endpoint but still runs: neither keep it nor start another beside it.
    throw new DaemonEndpointOwnershipError(
      'Daemon replacement aborted: the retiring stale daemon did not exit in time'
    )
  }
  console.warn(
    `[daemon] Stopped stale daemon that ran no terminal or agent; dropped ${endedRelayCount ?? 0} ended agent relay(s) whose output was already collected`
  )
  return true
}
