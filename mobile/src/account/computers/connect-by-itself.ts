import type { ListedComputer } from '#shared/connector-computer-contract'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { loadRemovedComputers } from '../../host-catalog/removed-computers'
import { isScanRunning } from '../../pairing/running-scans'
import { nextToConnect } from './account-computers'
import type { OpenResult, PhoneComputersState } from './phone-computers'

// One that is listed as on answers in seconds; the next ones wait for it, later ones for the next refresh.
const CONNECT_MS = 30_000

type Computers = {
  getState: () => PhoneComputersState
  signInKey: () => string | null | undefined
  isOpening: () => boolean
  open: (computer: ListedComputer, signal: AbortSignal) => Promise<OpenResult>
  refresh: () => Promise<void>
  show: (next: { connecting: boolean }) => void
}

/** Opens the account's computers that are on, as a tap would and each once per sign-in. */
export function createConnectByItself(computers: Computers) {
  let onConnected: ((hostId: string) => void) | null = null
  let running: AbortController | null = null
  let tried = new Set<string>()
  let hasLooked = false

  const isWanted = () => onConnected !== null

  function look(): void {
    computers.show({ connecting: isWanted() && !!computers.signInKey() && !hasLooked })
    if (isWanted()) {
      void computers.refresh()
    }
  }

  /** One after the other, as the service holds one wait per phone. */
  async function connectAll(): Promise<void> {
    if (!isWanted() || running) {
      return
    }
    const stop = new AbortController()
    running = stop
    const startedAt = performance.now()
    try {
      while ((await connectNext(stop.signal)) && performance.now() - startedAt < CONNECT_MS) {
        // The next one.
      }
    } catch {
      // The host list could not be read; the next refresh tries again.
    }
    if (running === stop) {
      running = null
      hasLooked = computers.getState().list !== null
      computers.show({ connecting: false })
    }
  }

  function end(): void {
    running?.abort()
    running = null
  }

  /** Whether to go on. A tap or a scan goes first, and the next refresh takes it from there. */
  async function connectNext(stopped: AbortSignal): Promise<boolean> {
    const isFree = () => !stopped.aborted && !computers.isOpening() && !isScanRunning()
    const [stored, removed] = await Promise.all([loadHostCatalog(), loadRemovedComputers()])
    const skip = new Set([...tried, ...removed])
    const next = nextToConnect(stored, computers.getState(), computers.signInKey(), skip)
    if (!next || !isFree()) {
      return false
    }
    const triedBefore = tried
    triedBefore.add(next.publicKey)
    const stop = new AbortController()
    const abort = () => stop.abort()
    stopped.addEventListener('abort', abort)
    let isLate = false
    const timer = setTimeout(() => {
      isLate = true
      abort()
    }, CONNECT_MS)
    const result = await computers.open(next, stop.signal)
    clearTimeout(timer)
    stopped.removeEventListener('abort', abort)
    if (result.status === 'opened') {
      onConnected?.(result.hostId)
    } else if (result.status === 'cancelled' && !isLate) {
      triedBefore.delete(next.publicKey)
      return false
    }
    return isFree() && result.status !== 'unreachable'
  }

  return {
    connectAll,
    /** Somebody else signed in, or nobody. */
    startOver: () => {
      end()
      tried = new Set()
      hasLooked = false
      look()
    },
    start: (onOpened: (hostId: string) => void): (() => void) => {
      onConnected = onOpened
      look()
      return () => {
        onConnected = null
        end()
      }
    }
  }
}
