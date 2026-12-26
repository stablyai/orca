import { useEffect, useState } from 'react'
import type { WslHostStatus } from '../../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { PtyTransport } from '../../pty-transport-types'
import { isPaneOpening, noWaitingPanes } from './wsl-start-waiting-panes'

/**
 * The panes to show "Starting <distro>…": all while a person's start boots the host, then each one
 * until its own terminal takes keys, because Ready alone still drops what is typed. Call it after
 * `useRetryPanesWhenWslHostReturns`, which reopens the panes.
 */
export function useWslHostStartingPanes(
  host: Pick<WslHostStatus, 'state' | 'startingForUser'> | undefined,
  {
    paneTransportsRef,
    wslStartWaitingPaneIds: waiting,
    setWslStartWaitingPaneIds: setWaiting
  }: {
    paneTransportsRef: {
      readonly current: ReadonlyMap<number, Pick<PtyTransport, 'getRecoveryState'>>
    }
    wslStartWaitingPaneIds: ReadonlySet<number>
    setWslStartWaitingPaneIds: (ids: ReadonlySet<number>) => void
  }
): (paneId: number) => boolean {
  const [starting, setStarting] = useState(false)
  const isBooting = host?.startingForUser === true
  const isReady = host?.state === 'ready'
  if (isBooting && !starting) {
    setStarting(true)
  } else if (starting && !isBooting && !isReady) {
    setStarting(false)
  }
  useEffect(() => {
    if (!isReady) {
      setWaiting(noWaitingPanes)
    } else if (starting) {
      const opening = [...paneTransportsRef.current].filter(([, transport]) =>
        isPaneOpening(transport.getRecoveryState?.())
      )
      setWaiting(new Set(opening.map(([paneId]) => paneId)))
      // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Only now do the reopened panes say how they are.
      setStarting(false)
    }
  }, [isReady, starting, paneTransportsRef, setWaiting])
  return (paneId) => starting || waiting.has(paneId)
}
