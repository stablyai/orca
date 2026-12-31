import type { ConnectorConnectSource } from '#shared/connectors/connector-cloud-contract'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { tripOf } from './connector-connect-store'
import type { ConnectorLoopbackHandle } from '@/lib/connector-loopback-relay'

const OVER = Symbol('connector attempt over')

/**
 * One go at a connector trip. A newer go, a cancel or (on this computer's own host) another Orca
 * account replaces it, and from then on it may no longer open or show anything.
 */
export type ConnectorAttempt = ReturnType<typeof beginConnectorAttempt>

/** Begins the newest go at the trip, which replaces the one before it. */
export function beginConnectorAttempt(hostId: ExecutionHostId, source: ConnectorConnectSource) {
  const trip = tripOf(hostId, source)
  const request = ++trip.latest
  let listener: ConnectorLoopbackHandle | null = null

  const isCurrent = (): boolean => request === trip.latest
  const end = (): never => {
    throw OVER
  }
  const closeListener = (): void => {
    listener?.cancel()
    listener = null
  }

  return {
    hostId,
    source,
    trip,
    request,
    isCurrent,
    /** Stops `run`'s work here. */
    end,
    /** Hands on what was just awaited, or stops `run`'s work if the attempt was replaced meanwhile. */
    ifCurrent<T>(awaited: T): T {
      return isCurrent() ? awaited : end()
    },
    listener: () => listener,
    /** Takes over `opened`: it is closed when `run` ends, unless `handOverListener` took it. */
    holdListener(opened: ConnectorLoopbackHandle | null): void {
      listener = opened
    },
    closeListener,
    /** Gives the listener to the way back, which then closes it. */
    handOverListener(): ConnectorLoopbackHandle | null {
      const handed = listener
      listener = null
      return handed
    },
    /** Runs the attempt's work until it returns or the attempt is over; a listener it still holds is closed. */
    async run(work: () => Promise<void>): Promise<void> {
      try {
        await work()
      } catch (error) {
        if (error !== OVER) {
          throw error
        }
      } finally {
        closeListener()
      }
    }
  }
}
