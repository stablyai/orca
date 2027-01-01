import { replaceEqualDeep } from '@tanstack/react-query'
import { createListenerSet } from '#shared/collections/listener-set'
import type { ListedComputer } from '#shared/connector-computer-contract'
import { dropSharedHostListLoad } from '../../host-catalog/host-list-load-sharing'
import { forgetHostInstallation } from '../../host-descriptors/direct-pairing-installations'
import { isLeftover, loadStoredHostProfiles } from '../../host-catalog/host-metadata-store'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { loadRemovedComputers } from '../../host-catalog/removed-computers'
import { startPreProfilePairing } from '../../pairing/pre-profile-pairing-coordinator'
import { isScanRunning, subscribeRunningScans } from '../../pairing/running-scans'
import { phoneAccount, type PhoneAccount } from '../phone-account'
import { isReadable, nextToConnect, readAccountList, type AccountList } from './account-computers'
import { computersServiceUrl } from '../sign-in-service-url'
import { isConfirmed, type ComputerKeys } from './computer-keys'
import { askForCode, listComputers, type OpenRefusal } from './computers-service'

const PAIRING_TIMEOUT_MS = 25_000
const ASK_KEYS_MS = 5 * 60_000
// While a computer is held back; just under Home's minute.
const ASK_KEYS_SOON_MS = 50_000
// One that is listed as on answers in seconds; the next ones wait for it, later ones for the next refresh.
const CONNECT_MS = 30_000

export type PhoneComputersState = {
  /** The last list this sign-in read, whatever failed since; null until there is one. */
  list: AccountList | null
  /** Which computers are the account's, as the sign-in service last said; null until it did. */
  known: ComputerKeys | null
  /** `off`: this build lists none. `unreachable`: the newest try got no readable answer. */
  problem: 'off' | 'unreachable' | null
  /** From the sign-in or the app's start until the phone has tried to connect by itself. */
  connecting: boolean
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
  /**
   * Opens the account's computers that are on, as a tap would and each once per sign-in, as far as Home
   * keeps computers connected. Returns its stop.
   */
  connectByItself: (onOpened: (hostId: string) => void) => () => void
  /** Runs while the app does. Returns its stop. */
  start: (removeHost: RemoveHost) => () => void
}

const UNKNOWN: PhoneComputersState = { list: null, known: null, problem: null, connecting: false }
const SWITCHED_OFF: PhoneComputersState = { ...UNKNOWN, problem: 'off' }

const OFF: PhoneComputers = {
  getState: () => SWITCHED_OFF,
  subscribe: () => () => {},
  refresh: async () => {},
  open: async () => ({ status: 'failed' }),
  connectByItself: () => () => {},
  start: () => () => {}
}

export function createPhoneComputers(account: PhoneAccount, serviceUrl: string): PhoneComputers {
  const listeners = createListenerSet()
  let state = UNKNOWN
  let signIn: string | null | undefined
  let opening: AbortController | null = null
  let refreshing: Promise<void> | null = null
  let keysAskedAt = -Infinity
  let keysAskedFor = new Set<string>()
  let removeHost: RemoveHost = async () => {}
  let onConnected: ((hostId: string) => void) | null = null
  let connecting: AbortController | null = null
  let tried = new Set<string>()
  let hasLooked = false

  function show(next: Partial<PhoneComputersState>): void {
    state = replaceEqualDeep<PhoneComputersState>(state, { ...state, ...next })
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
        hosts.filter((host) => isLeftover(host, hosts, current)).map(({ id }) => removeHost(id))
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
    keysAskedAt = -Infinity
    keysAskedFor = new Set()
    tried = new Set()
    hasLooked = false
    const known = account.heldSession()?.computerKeys ?? null
    show({ ...UNKNOWN, known, connecting: isToConnect() })
    void removeLeftovers().catch(() => {})
    if (onConnected) {
      void refresh()
    }
  }

  /** A scan goes first. It may also have made what the sign-in had opened a leftover. */
  function followScan(): void {
    if (isScanRunning()) {
      opening?.abort()
    } else {
      void removeLeftovers().catch(() => {})
    }
  }

  function areKeysDue(held: ListedComputer[]): boolean {
    const isNew = held.some((one) => !keysAskedFor.has(one.publicKey))
    held.forEach((one) => keysAskedFor.add(one.publicKey))
    // Not the wall clock, which can be set back.
    const age = performance.now() - keysAskedAt
    const failed = held.length > 0 && state.problem !== null
    return isNew || failed || age >= (held.length > 0 ? ASK_KEYS_SOON_MS : ASK_KEYS_MS)
  }

  /** Null when it can't be told now; what was said before stays. */
  async function askKeys(): Promise<ComputerKeys | null> {
    const by = signIn
    keysAskedAt = performance.now()
    const known = await account.computerKeys().catch(() => null)
    if (!known || signIn !== by) {
      return null
    }
    show({ known })
    return known
  }

  function refresh(): Promise<void> {
    if (!signIn || refreshing) {
      return refreshing ?? Promise.resolve()
    }
    const asked: Promise<void> = listComputers(serviceUrl, account)
      .catch(() => null)
      .then(async (answer) => {
        // Another sign-in has its own, which this one must not touch.
        if (refreshing !== asked) {
          return
        }
        const list = answer ? readAccountList(answer, state.list) : state.list
        const problem = answer && isReadable(answer) ? null : 'unreachable'
        const held = list?.computers.filter((one) => !isConfirmed(state.known, one.publicKey)) ?? []
        // With one held back only once its check is through, or it would look like no computer.
        if (held.length === 0) {
          show({ list, problem })
        }
        const failed = list && areKeysDue(held) && !(await askKeys()) && held.length > 0
        if (refreshing === asked) {
          refreshing = null
          show({ list, problem: failed ? 'unreachable' : problem })
          void connectAll()
        }
      })
    refreshing = asked
    return asked
  }

  async function kept(publicKey: string): Promise<OpenResult | null> {
    const host = (await loadHostCatalog()).find((one) => one.publicKeyB64 === publicKey)
    return host ? { status: 'opened', hostId: host.id } : null
  }

  /** Asked each time, as only a fresh answer counts. One the phone has pairs again with the same key. */
  async function refusalOf(publicKey: string, renew: boolean): Promise<OpenResult | null> {
    if (renew && (await kept(publicKey))) {
      return null
    }
    const known = await askKeys()
    return isConfirmed(known, publicKey) ? null : { status: known ? 'failed' : 'unreachable' }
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
    // First, as a computer that is off may not answer for hours.
    const refused = await refusalOf(publicKey, renew)
    if (refused) {
      return refused
    }
    const offer = await askForCode(serviceUrl, account, computerId, signal)
    if (typeof offer === 'string') {
      return { status: offer }
    }
    // A code for any other key is not from the computer that was tapped.
    if (offer.publicKeyB64 !== publicKey || !offer.relay) {
      return { status: 'failed' }
    }
    // Again, as it may have left the account during that wait.
    const refusedNow = await refusalOf(publicKey, renew)
    if (refusedNow) {
      return refusedNow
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
    if (opening === stop) {
      opening = null
    }
    if (account.signInKey() !== by) {
      return { status: 'signed-out' }
    }
    return stop.signal.aborted ? { status: 'cancelled' } : end
  }

  const isWanted = () => onConnected !== null
  const isToConnect = () => isWanted() && !!signIn && !hasLooked

  /** One after the other, as the service holds one wait per phone. */
  async function connectAll(): Promise<void> {
    if (!isWanted() || connecting) {
      return
    }
    const stop = new AbortController()
    connecting = stop
    const startedAt = performance.now()
    try {
      while ((await connectNext(stop.signal)) && performance.now() - startedAt < CONNECT_MS) {
        // The next one.
      }
    } catch {
      // The host list could not be read; the next refresh tries again.
    }
    connecting = null
    hasLooked = state.list !== null
    show({ connecting: false })
    // The app came back meanwhile.
    if (stop.signal.aborted && isWanted()) {
      void refresh()
    }
  }

  /** Whether to go on. A tap or a scan goes first, and the next refresh takes it from there. */
  async function connectNext(stopped: AbortSignal): Promise<boolean> {
    const isFree = () => !stopped.aborted && !opening && !isScanRunning()
    const [stored, removed] = await Promise.all([loadHostCatalog(), loadRemovedComputers()])
    const next = nextToConnect(stored, state, signIn, new Set([...tried, ...removed]))
    if (!next || !isFree()) {
      return false
    }
    const triedBefore = tried
    triedBefore.add(next.publicKey)
    const stop = new AbortController()
    const end = () => stop.abort()
    stopped.addEventListener('abort', end)
    let isLate = false
    const timer = setTimeout(() => {
      isLate = true
      end()
    }, CONNECT_MS)
    const result = await open(next, stop.signal)
    clearTimeout(timer)
    stopped.removeEventListener('abort', end)
    if (result.status === 'opened') {
      onConnected?.(result.hostId)
    } else if (result.status === 'cancelled' && !isLate) {
      triedBefore.delete(next.publicKey)
      return false
    }
    return isFree() && result.status !== 'unreachable'
  }

  function connectByItself(onOpened: (hostId: string) => void): () => void {
    onConnected = onOpened
    show({ connecting: isToConnect() })
    void refresh()
    return () => {
      onConnected = null
      connecting?.abort()
    }
  }

  return {
    getState: () => state,
    subscribe: listeners.subscribe,
    refresh,
    open,
    connectByItself,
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
