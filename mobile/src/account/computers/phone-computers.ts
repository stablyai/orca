import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import type { ListedComputer } from '../../../../src/shared/connector-computer-contract'
import { dropSharedHostListLoad } from '../../host-catalog/host-list-load-sharing'
import { loadStoredHostProfiles } from '../../host-catalog/host-metadata-store'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { isMobileRelayPairingInFlight } from '../../pairing/mobile-relay-pairing-journal-store'
import { startPreProfilePairing } from '../../pairing/pre-profile-pairing-coordinator'
import { phoneAccount, type PhoneAccount } from '../phone-account'
import { computersServiceUrl } from '../sign-in-service-url'
import { askForCode, listComputers, type OpenRefusal } from './computers-service'

const PAIRING_TIMEOUT_MS = 25_000

export type PhoneComputersState = {
  /** The account's computers as this sign-in last had them. */
  computers: readonly ListedComputer[]
  /** Only `listed` with no computers means there are none. */
  list: 'unknown' | 'listed' | 'unreachable'
}

export type OpenResult = { status: 'opened'; hostId: string } | { status: OpenRefusal }

type RemoveHost = (hostId: string) => Promise<void>

export type PhoneComputers = {
  /** The same object until something changes. */
  getState: () => PhoneComputersState
  subscribe: (listener: () => void) => () => void
  refresh: () => Promise<void>
  /** Makes a listed computer one of this phone's hosts. Waits while it is off, until `signal`. */
  open: (computer: ListedComputer, signal: AbortSignal) => Promise<OpenResult>
  /** Runs while the app does. Returns its stop. */
  start: (removeHost: RemoveHost) => () => void
}

const UNKNOWN: PhoneComputersState = { computers: [], list: 'unknown' }

const OFF: PhoneComputers = {
  getState: () => UNKNOWN,
  subscribe: () => () => {},
  refresh: async () => {},
  open: async () => ({ status: 'failed' }),
  start: () => () => {}
}

export function createPhoneComputers(account: PhoneAccount, serviceUrl: string): PhoneComputers {
  const listeners = createListenerSet()
  let state = UNKNOWN
  let signIn: string | null | undefined
  let opening: AbortController | null = null
  let refreshing: Promise<void> | null = null
  let removeHost: RemoveHost = async () => {}

  function show(next: PhoneComputersState): void {
    state = next
    listeners.notify()
  }

  /** Only housekeeping: what a sign-in brought counts as not there as soon as it is over. */
  async function removeLeftovers(): Promise<void> {
    const hosts = (await loadStoredHostProfiles()) ?? []
    // Asked after the list, so any other sign-in in it is over for good.
    const current = account.signInKey()
    for (const { id, openedBy } of hosts) {
      if (current !== undefined && openedBy && openedBy !== current) {
        await removeHost(id).catch(() => {})
      }
    }
  }

  /** At start and whenever the account changes. */
  function follow(): void {
    const current = account.signInKey()
    if (current === signIn) {
      return
    }
    signIn = current
    opening?.abort()
    // One still running answers for the sign-in before.
    refreshing = null
    dropSharedHostListLoad()
    show(UNKNOWN)
    void removeLeftovers().catch(() => {})
  }

  function refresh(): Promise<void> {
    const askedBy = signIn
    refreshing ??= listComputers(serviceUrl, account)
      .then((computers) => {
        if (askedBy && askedBy === signIn) {
          show(computers ? { computers, list: 'listed' } : { ...state, list: 'unreachable' })
        }
      })
      .finally(() => {
        refreshing = null
      })
    return refreshing
  }

  async function kept(publicKey: string): Promise<OpenResult | null> {
    const host = (await loadHostCatalog()).find((one) => one.publicKeyB64 === publicKey)
    return host ? { status: 'opened', hostId: host.id } : null
  }

  async function pair(
    { computerId, publicKey }: ListedComputer,
    openedBy: string,
    signal: AbortSignal
  ): Promise<OpenResult> {
    const before = await kept(publicKey)
    if (before) {
      return before
    }
    const offer = await askForCode(serviceUrl, account, computerId, signal)
    if (typeof offer === 'string') {
      return { status: offer }
    }
    // A code for any other key is not from the computer that was tapped.
    if (offer.publicKeyB64 !== publicKey || !offer.relay) {
      return { status: 'failed' }
    }
    // A scan that is still running goes first.
    if (signal.aborted || isMobileRelayPairingInFlight()) {
      return { status: signal.aborted ? 'cancelled' : 'failed' }
    }
    const attempt = startPreProfilePairing({ offer, timeoutMs: PAIRING_TIMEOUT_MS, openedBy })
    signal.addEventListener('abort', attempt.dispose)
    await attempt.result.catch(() => {})
    // Asked of the list, as one paired by code meanwhile stays that.
    return (await kept(publicKey)) ?? { status: signal.aborted ? 'cancelled' : 'failed' }
  }

  /** One at a time: a newer tap ends the one before. */
  async function open(computer: ListedComputer, signal: AbortSignal): Promise<OpenResult> {
    const by = account.signInKey()
    if (!by) {
      return { status: 'signed-out' }
    }
    opening?.abort()
    const stop = new AbortController()
    opening = stop
    signal.addEventListener('abort', () => stop.abort())
    if (signal.aborted) {
      stop.abort()
    }
    const end = await pair(computer, by, stop.signal).catch((): OpenResult => ({
      status: 'failed'
    }))
    return account.signInKey() === by ? end : { status: 'signed-out' }
  }

  return {
    getState: () => state,
    subscribe: listeners.subscribe,
    refresh,
    open,
    start: (remove) => {
      removeHost = remove
      follow()
      return account.subscribe(follow)
    }
  }
}

export const phoneComputers = computersServiceUrl
  ? createPhoneComputers(phoneAccount, computersServiceUrl)
  : OFF
