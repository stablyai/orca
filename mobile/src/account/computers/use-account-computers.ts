import { useIsFocused } from 'expo-router'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { subscribeConnectionRevival } from '../../diagnostics/connection/connection-revival-signal'
import type { HostCatalogEntry, HostProfile } from '../../host-catalog/host-profile'
import { phoneAccount } from '../phone-account'
import { canRemove, withAccountComputers, type HomeComputer } from './account-computers'
import { phoneComputers, type PhoneComputersState } from './phone-computers'
import { computersServiceUrl } from '../sign-in-service-url'

// While there is none, the screen says it waits for one.
const REFRESH_NONE_MS = 10_000
const REFRESH_MS = 60_000

// Nothing to follow while sign-in is off.
const usePageShown = computersServiceUrl ? useIsFocused : () => false

export function usePhoneComputersState(): PhoneComputersState {
  return useSyncExternalStore(phoneComputers.subscribe, phoneComputers.getState)
}

export function useSignInKey(): string | null | undefined {
  return useSyncExternalStore(phoneAccount.subscribe, phoneAccount.signInKey)
}

export function useCanRemove(
  host: Pick<HostCatalogEntry, 'openedBy' | 'publicKeyB64'> | null
): boolean {
  const state = usePhoneComputersState()
  // The app can start on a computer's page, before Home has asked for the list.
  useAccountComputersRefresh(usePageShown() && host !== null && !host.openedBy, false)
  return host !== null && canRemove(host, state)
}

/** The computer that "Remove computer?" asks about; none for good once it can't be removed. */
export function useRemoveQuestion() {
  const state = usePhoneComputersState()
  const [host, setHost] = useState<HomeComputer | HostProfile | null>(null)
  if (host && !canRemove(host, state)) {
    setHost(null)
  }
  return [host, setHost] as const
}

/** `stored` with the account's computers; `stored` itself while sign-in is off. */
export function useHomeComputers(stored: HostCatalogEntry[]): HomeComputer[] {
  const state = usePhoneComputersState()
  const signInKey = useSignInKey()
  return useMemo(() => withAccountComputers(stored, state, signInKey), [stored, state, signInKey])
}

/** Keeps the account's list fresh while `shown`; asks nothing while signed out. */
export function useAccountComputersRefresh(shown: boolean, none: boolean): void {
  const signInKey = useSignInKey()
  useEffect(() => {
    if (!shown || !signInKey || phoneComputers.getState().problem === 'off') {
      return undefined
    }
    const refresh = () => void phoneComputers.refresh()
    refresh()
    const timer = setInterval(refresh, none ? REFRESH_NONE_MS : REFRESH_MS)
    // Timers stand still while the app is in the background.
    const stopRevival = subscribeConnectionRevival(refresh)
    return () => {
      clearInterval(timer)
      stopRevival()
    }
  }, [shown, signInKey, none])
}
