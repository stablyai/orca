import { useEffect, useRef } from 'react'
import type { WslHostConnectionState } from '../../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { PtyTransport } from '../../pty-transport-types'

type RetriablePane = Pick<
  PtyTransport,
  'getRuntimeEnvironmentId' | 'retryRecovery' | 'reopenAfterHostReturned'
>

/** Arms on a stop or while WSL hosts are off and the host is not Ready; fires once that host is Ready. */
export function wslHostReturnStep(
  armedFor: string | null,
  ownerEnvironmentId: string | null,
  status: WslHostConnectionState | undefined,
  refusedUntilReady: boolean
): { armedFor: string | null; returned: boolean } {
  if (status === 'distro-stopped' || refusedUntilReady) {
    return { armedFor: ownerEnvironmentId, returned: false }
  }
  if (status !== 'ready' || !ownerEnvironmentId || armedFor !== ownerEnvironmentId) {
    return { armedFor, returned: false }
  }
  return { armedFor: null, returned: true }
}

/**
 * A pane refused by its WSL host (stopped, or waiting on the user's Connect) gave up; the host
 * reaching Ready by any path must revive it, or the pane stays dead under a stale error.
 */
export function useRetryPanesWhenWslHostReturns(
  ownerEnvironmentId: string | null,
  /** The owner's WSL host state, from the caller's own subscription (no listener of its own). */
  status: WslHostConnectionState | undefined,
  /** WSL hosts off and the owner host not Ready: its refusals end when it reaches Ready. */
  refusedUntilReady: boolean,
  paneTransports: { readonly current: ReadonlyMap<number, RetriablePane> },
  /** Clears the refusal errors from the panes; they are no longer true. */
  onHostReturned?: () => void
): void {
  const armedHost = useRef<string | null>(null)
  useEffect(() => {
    const step = wslHostReturnStep(armedHost.current, ownerEnvironmentId, status, refusedUntilReady)
    armedHost.current = step.armedFor
    if (!step.returned) {
      return
    }
    onHostReturned?.()
    for (const transport of paneTransports.current.values()) {
      // The card's rule: a pane with no server yet is still the workspace's; one on another never met this stop.
      const paneEnvironmentId = transport.getRuntimeEnvironmentId
        ? transport.getRuntimeEnvironmentId()
        : ownerEnvironmentId
      // Why both: a refused connect left the pane idle, with no retry armed to resume.
      if (
        (paneEnvironmentId == null || paneEnvironmentId === ownerEnvironmentId) &&
        !transport.retryRecovery?.()
      ) {
        transport.reopenAfterHostReturned?.()
      }
    }
  }, [status, refusedUntilReady, ownerEnvironmentId, paneTransports, onHostReturned])
}
