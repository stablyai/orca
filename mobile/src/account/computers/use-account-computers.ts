import { replaceEqualDeep } from '@tanstack/react-query'
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction
} from 'react'
import { subscribeConnectionRevival } from '../../diagnostics/connection/connection-revival-signal'
import type { HostCatalogEntry, HostProfile } from '../../host-catalog/host-profile'
import { useAppScreenFocus } from '../../navigation/use-app-screen-focus'
import { phoneAccount, startsWithSignIn, usePhoneAccountState } from '../phone-account'
import { computersServiceUrl } from '../sign-in-service-url'
import { subscribeHostListLoadRevision } from '../../host-catalog/host-list-load-sharing'
import { loadHostCatalog, loadHosts, peekHosts } from '../../host-catalog/host-store'
import { canRemove, shownHosts, withAccountComputers, type HomeComputer } from './account-computers'
import { phoneComputers, type PhoneComputersState } from './phone-computers'

// While there is none, the screen says it waits for one.
const REFRESH_NONE_MS = 10_000
const REFRESH_MS = 60_000

export function usePhoneComputersState(): PhoneComputersState {
  return useSyncExternalStore(phoneComputers.subscribe, phoneComputers.getState)
}

export function useSignInKey(): string | null | undefined {
  return useSyncExternalStore(phoneAccount.subscribe, phoneAccount.signInKey)
}

export function useCanRemove(
  host: Pick<HostCatalogEntry, 'openedBy' | 'publicKeyB64' | 'keptByAccount'> | null
): boolean {
  const state = usePhoneComputersState()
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

/** Those of `hosts` that a person sees; `hosts` itself while sign-in is off. */
export function useShown<T extends HostCatalogEntry | HostProfile>(hosts: T[] | null): T[] | null {
  const state = usePhoneComputersState()
  const signInKey = useSignInKey()
  return useMemo(() => hosts && shownHosts(hosts, state, signInKey), [hosts, state, signInKey])
}

/** The same at one moment, for a list that is read once. */
export function shownNow<T extends HostCatalogEntry | HostProfile>(hosts: T[]): T[] {
  return shownHosts(hosts, phoneComputers.getState(), phoneAccount.signInKey())
}

/** Those of the computers `read` finds that a person sees; null until they are read. */
export function useShownRead<T extends HostCatalogEntry | HostProfile>(
  read: () => Promise<T[]>,
  { first, onFailed }: { first?: () => T[] | null; onFailed?: () => void } = {}
): T[] | null {
  const signInKey = useSignInKey()
  const [hosts, setHosts] = useState<T[] | null>(first ?? null)
  // Again once it is known who is signed in: until then their computers are left out.
  useEffect(() => {
    let live = true
    void read().then(
      (found) => live && setHosts(found),
      () => live && onFailed?.()
    )
    return () => {
      live = false
    }
  }, [read, onFailed, signInKey])
  return useShown(hosts)
}

/** The computers a settings page lists; null until they are read. */
export function useShownHosts(): HostProfile[] | null {
  return useShownRead(loadHosts, { first: peekHosts })
}

/** Reads the stored computers when the page comes to the front, and again as in `useShownHosts`. */
export function useReadOnFocus(read: (signInKey: string | null | undefined) => () => void): void {
  const signInKey = useSignInKey()
  useAppScreenFocus(useCallback(() => read(signInKey), [read, signInKey]))
}

/** Whether the phone is connecting to the account's computers by itself. Home reads the stored ones again as they come, also later. */
export function useConnectedByItself(
  shown: boolean,
  setStored: Dispatch<SetStateAction<HostCatalogEntry[] | null>>
): boolean {
  const { connecting } = usePhoneComputersState()
  const reads = shown && computersServiceUrl !== null
  useEffect(() => {
    if (!reads) {
      return undefined
    }
    let newest = 0
    return subscribeHostListLoadRevision(() => {
      const read = ++newest
      void loadHostCatalog().then(
        (stored) => read === newest && setStored((before) => replaceEqualDeep(before, stored)),
        () => {}
      )
    })
  }, [reads, setStored])
  return connecting
}

function useAreComputersIn(): boolean {
  const signedOut = startsWithSignIn(usePhoneAccountState())
  const { connecting, list, problem } = usePhoneComputersState()
  const [stored, setStored] = useState<number | null>(null)
  const [hadSome, setHadSome] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    const found = (count: number) => {
      if (live) {
        setStored(count)
        setHadSome((before) => before ?? count > 0)
      }
    }
    const read = () =>
      void loadHostCatalog().then(
        (hosts) => found(hosts.length),
        () => live && setStored((before) => before ?? 0)
      )
    read()
    const stop = subscribeHostListLoadRevision(read)
    return () => {
      live = false
      stop()
    }
  }, [])
  if (hadSome) {
    return true
  }
  if (stored === null || connecting) {
    return false
  }
  return stored > 0 || (!signedOut && (list !== null || problem !== null))
}

/** False while the phone has no computer because nobody signed in yet, or connects to the account's. */
export const useComputersIn: () => boolean = computersServiceUrl ? useAreComputersIn : () => true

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
