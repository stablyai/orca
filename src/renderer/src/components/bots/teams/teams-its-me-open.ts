// "It's me" in Microsoft Teams, from `orca://teams/connect`: whom it was made for, until it is closed.
import { useEffect, useSyncExternalStore } from 'react'
import { readTeamsOffer } from '@/lib/bot-teams-state'
import { isConnectorSetupOpen } from '@/lib/connector-setup-open'
import { hostConnectorAccount, useHostConnectorAccount } from '@/lib/signed-in-orca-account'
import { createListenerSet } from '#shared/collections/listener-set'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

let itsMe: { pressed: string; account: string | null } | null = null
const listeners = createListenerSet()
let presses = 0

function publish(next: typeof itsMe): void {
  itsMe = next
  listeners.notify()
}

/** Does nothing unless this account surely has Teams now and no setup is open: it can be pressed again
 *  in Teams. */
export async function openTeamsItsMe(pressed: string): Promise<void> {
  const press = ++presses
  const account = hostConnectorAccount(LOCAL_EXECUTION_HOST_ID)
  const { status } = await readTeamsOffer(LOCAL_EXECUTION_HOST_ID)
  // A newer link was pressed, or another account signed in, while it was asked.
  if (press !== presses || account !== hostConnectorAccount(LOCAL_EXECUTION_HOST_ID)) {
    return
  }
  if (status === 'on' && (itsMe || !isConnectorSetupOpen())) {
    publish({ pressed, account })
  }
}

export const closeTeamsItsMe = (): void => publish(null)

/** Closed for good once another account signs in: it was confirmed for that one alone. */
export function useTeamsItsMe(): string | null {
  const open = useSyncExternalStore(listeners.subscribe, () => itsMe)
  const account = useHostConnectorAccount(LOCAL_EXECUTION_HOST_ID)
  const current = open?.account === account
  useEffect(() => {
    if (!current) {
      closeTeamsItsMe()
    }
  }, [current])
  return current ? (open?.pressed ?? null) : null
}
