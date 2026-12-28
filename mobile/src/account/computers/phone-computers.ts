import { replaceEqualDeep } from '@tanstack/react-query'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import type { ListedComputer } from '../../../../src/shared/connector-computer-contract'
import { dropSharedHostListLoad } from '../../host-catalog/host-list-load-sharing'
import { forgetHostInstallation } from '../../host-descriptors/direct-pairing-installations'
import { isLeftover, loadStoredHostProfiles } from '../../host-catalog/host-metadata-store'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { startPreProfilePairing } from '../../pairing/pre-profile-pairing-coordinator'
import { isScanRunning, subscribeRunningScans } from '../../pairing/running-scans'
import { phoneAccount, type PhoneAccount } from '../phone-account'
import { hasLeft, isReadable, readAccountList, type AccountList } from './account-computers'
import { computersServiceUrl } from '../sign-in-service-url'
import { askForCode, listComputers, type OpenRefusal } from './computers-service'

const PAIRING_TIMEOUT_MS = 25_000

export type PhoneComputersState = {
  /** The last list this sign-in read, whatever failed since; null until there is one. */
  list: AccountList | null
  /** `off`: this build lists none. `unreachable`: the newest try got no readable answer. */
  problem: 'off' | 'unreachable' | null
  signedIn: boolean
}

export type OpenResult = { status: 'opened'; hostId: string } | { status: OpenRefusal }

type RemoveHost = (hostId: string) => Promise<void>

export type PhoneComputers = {
  /** The same object until something changes. */
  getState: () => PhoneComputersState
  subscribe: (listener: () => void) => () => void
  refresh: () => Promise<void>
  /**
   * Makes a listed computer one of this phone's hosts. Waits while it is off, until `signal`. `renew`:
   * also when it is one already, as it no longer lets the phone in.
   */
  open: (computer: ListedComputer, signal: AbortSignal, renew?: boolean) => Promise<OpenResult>
  /** Runs while the app does. Returns its stop. */
  start: (removeHost: RemoveHost) => () => void
}

const UNKNOWN: PhoneComputersState = { list: null, problem: null, signedIn: false }
const SWITCHED_OFF: PhoneComputersState = { ...UNKNOWN, problem: 'off' }

const OFF: PhoneComputers = {
  getState: () => SWITCHED_OFF,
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

  /** Only housekeeping: they already count as not there. */
  async function removeLeftovers(): Promise<void> {
    const hosts = (await loadStoredHostProfiles()) ?? []
    // Asked after the list, so any other sign-in in it is over for good.
    const current = account.signInKey()
    if (current !== undefined) {
      // Together, so one that is slow keeps no other's connection open.
      await Promise.allSettled(
        hosts
          .filter(
            (host) =>
              isLeftover(host, hosts, current) || (host.openedBy && hasLeft(host, state.list))
          )
          .map(({ id }) => removeHost(id))
      )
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
    show({ ...UNKNOWN, signedIn: !!current })
    void removeLeftovers().catch(() => {})
  }

  /** A scan goes first. It may also have made what the sign-in had opened a leftover. */
  function followScan(): void {
    if (isScanRunning()) {
      opening?.abort()
    } else {
      void removeLeftovers().catch(() => {})
    }
  }

  function refresh(): Promise<void> {
    if (!signIn || refreshing) {
      return refreshing ?? Promise.resolve()
    }
    const asked: Promise<void> = listComputers(serviceUrl, account)
      .catch(() => null)
      .then((answer) => {
        // Another sign-in has its own, which this one must not touch.
        if (refreshing !== asked) {
          return
        }
        refreshing = null
        const list = answer ? readAccountList(answer, state.list) : state.list
        const problem = answer && isReadable(answer) ? null : 'unreachable'
        const before = state.list
        show(replaceEqualDeep<PhoneComputersState>(state, { list, problem, signedIn: true }))
        if (list?.complete && state.list !== before) {
          // Or one that left would be back after a restart, until the next list.
          void removeLeftovers().catch(() => {})
        }
      })
    refreshing = asked
    return asked
  }

  async function kept(publicKey: string): Promise<OpenResult | null> {
    const host = (await loadHostCatalog()).find((one) => one.publicKeyB64 === publicKey)
    return host ? { status: 'opened', hostId: host.id } : null
  }

  async function pair(
    { computerId, publicKey }: ListedComputer,
    openedBy: string,
    signal: AbortSignal,
    renew: boolean
  ): Promise<OpenResult> {
    const before = renew ? null : await kept(publicKey)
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
    if (signal.aborted || isScanRunning()) {
      return { status: signal.aborted ? 'cancelled' : 'failed' }
    }
    const attempt = startPreProfilePairing({ offer, timeoutMs: PAIRING_TIMEOUT_MS, openedBy })
    signal.addEventListener('abort', attempt.dispose)
    const paired = await attempt.result.then(
      ({ hostId }) => hostId,
      () => null
    )
    // Asked of the list, as one paired by code meanwhile stays that.
    const after = renew && !paired ? null : await kept(publicKey)
    if (paired && after?.status === 'opened' && after.hostId !== paired) {
      // Nothing was stored under it, but what the computer said of itself was remembered.
      forgetHostInstallation(paired)
    }
    return after ?? { status: signal.aborted ? 'cancelled' : 'failed' }
  }

  /** One at a time: a newer tap ends the one before. */
  async function open(
    computer: ListedComputer,
    signal: AbortSignal,
    renew = false
  ): Promise<OpenResult> {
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
    const end = await pair(computer, by, stop.signal, renew).catch((): OpenResult => ({
      status: 'failed'
    }))
    if (account.signInKey() !== by) {
      return { status: 'signed-out' }
    }
    return stop.signal.aborted ? { status: 'cancelled' } : end
  }

  return {
    getState: () => state,
    subscribe: listeners.subscribe,
    refresh,
    open,
    start: (remove) => {
      removeHost = remove
      follow()
      const stops = [account.subscribe(follow), subscribeRunningScans(followScan)]
      return () => stops.forEach((stop) => stop())
    }
  }
}

export const phoneComputers = computersServiceUrl
  ? createPhoneComputers(phoneAccount, computersServiceUrl)
  : OFF
