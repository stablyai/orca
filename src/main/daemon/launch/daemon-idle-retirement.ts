import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import type { DaemonClient } from '../transport/client/daemon-client'
import { settleRetiredProviderRelayStart } from '../../provider-relay/provider-relay-ownership'
import { safeCallback, toUnackedExitResult } from './daemon-cleanup-probes'
import { DaemonOperationCanceledError } from './daemon-endpoint-adoption'
import { waitForDaemonEndpointAndProcessDeadStatus } from './daemon-endpoint-exit-wait'
import { DAEMON_SHUTDOWN_TIMEOUT_MS } from './daemon-shutdown-deadline'
import type {
  CleanupDaemonForProtocolOptions,
  OrphanedDaemonCleanupResult
} from './daemon-spawner-types'

// Exceed the daemon's own shutdown deadline so an idle retiring daemon that hits its deadline finishes exiting first.
const DAEMON_IDLE_RETIRE_WAIT_MS = DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000
// Covers DaemonServerLifecycle.SHUTDOWN_REPLY_FLUSH_TIMEOUT_MS (1_000ms) plus listener close slack.
const IDLE_RETIRE_LISTENER_DRAIN_MS = 1_500
const IDLE_SHUTDOWN_RETRY_DELAY_MS = 50
export const IDLE_ERROR_EXIT_WAIT_MS = 2_500

/** Resolves false when the daemon keeps running because it has work. */
export async function requestIdleRetirement(
  client: DaemonClient,
  isCanceled: (() => boolean) | undefined
): Promise<boolean> {
  const instance = client.getDaemonIdentity()?.launchNonce
  // Retiring fences spawns on the daemon itself, so the starts it still owned can no longer start.
  const retired = (): true => {
    if (instance) {
      settleRetiredProviderRelayStart(instance)
    }
    return true
  }
  const first = await client.request<{ retiring?: boolean }>('shutdownIfIdle', undefined)
  if (first?.retiring === true) {
    return retired()
  }
  // A preceding short-lived probe client's disconnect may still be draining on the daemon.
  await new Promise((resolve) => setTimeout(resolve, IDLE_SHUTDOWN_RETRY_DELAY_MS))
  if (isCanceled?.()) {
    throw new DaemonOperationCanceledError('Daemon cleanup canceled')
  }
  const second = await client.request<{ retiring?: boolean }>('shutdownIfIdle', undefined)
  return second?.retiring === true && retired()
}

type RetiringDaemon = {
  socketPath: string
  pidPath: string
  pid: number | undefined
  identity: DaemonEndpointIdentity | null
}

export async function confirmIdleRetirement(
  { socketPath, pidPath, pid, identity }: RetiringDaemon,
  options: CleanupDaemonForProtocolOptions | undefined
): Promise<OrphanedDaemonCleanupResult> {
  const waitStatus = await waitForDaemonEndpointAndProcessDeadStatus(
    socketPath,
    pidPath,
    pid,
    options?.idleRetireWaitMs ?? DAEMON_IDLE_RETIRE_WAIT_MS,
    // Out-of-process daemons must confirm PID exit so disposeResources()/Rust host teardown cannot race replacement.
    {
      acceptUnlinkedAfterRetire: pid === process.pid,
      listenerDrainMs: IDLE_RETIRE_LISTENER_DRAIN_MS,
      expectedOwner: identity,
      onLiveOwner: liveOwnerReporter(options)
    }
  )
  return waitStatus === 'exited'
    ? { cleaned: true, killedCount: 0, killedRelayCount: 0, idleOutcome: 'retired' }
    : {
        cleaned: false,
        killedCount: 0,
        idleOutcome: waitStatus === 'replaced' ? 'replaced' : 'retiring-timeout'
      }
}

/** For a daemon whose connection dropped before it answered the retirement request. */
export async function checkUnansweredIdleRetirement(
  { socketPath, pidPath, pid, identity }: RetiringDaemon,
  hadOpenClient: boolean,
  options: CleanupDaemonForProtocolOptions | undefined
): Promise<OrphanedDaemonCleanupResult> {
  // Unacknowledged disconnects must not grant a listener-drain window: a live busy daemon bails out in 2 probes (~50ms).
  const waitStatus = await waitForDaemonEndpointAndProcessDeadStatus(
    socketPath,
    pidPath,
    pid,
    hadOpenClient
      ? (options?.idleRetireWaitMs ?? DAEMON_IDLE_RETIRE_WAIT_MS)
      : IDLE_ERROR_EXIT_WAIT_MS,
    { expectedOwner: identity, onLiveOwner: liveOwnerReporter(options) }
  )
  return toUnackedExitResult(waitStatus, 'retired')
}

function liveOwnerReporter(
  options: CleanupDaemonForProtocolOptions | undefined
): CleanupDaemonForProtocolOptions['onLiveOwnerObserved'] {
  return options?.onLiveOwnerObserved
    ? (owner) => safeCallback(() => options.onLiveOwnerObserved?.(owner))
    : undefined
}
