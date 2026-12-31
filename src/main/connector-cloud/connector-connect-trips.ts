// A Linear or GitHub connect run on this host for whichever client asks: the client opens the page
// (for a server, in that server's own browser session, whose loopback is the server's), and the host
// waits for the return and redeems it as its own Orca account.
import { randomUUID } from 'node:crypto'
import { BOT_SLACK_DESKTOP_ERRORS, type BotSlackResult } from '#shared/connector-bot-slack-contract'
import type { ConnectorConnectSource } from '#shared/connectors/connector-cloud-contract'
import type {
  ConnectorTripResult,
  ConnectorTripStart,
  ConnectorTripWait
} from '#shared/connectors/connector-connect-result'
import {
  type ClientLoopback,
  type ConnectAddAccess,
  connectConnector,
  connectorReturnEnd,
  type ConnectReturnTo,
  type KeepConnectLogin
} from './connector-connect'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

type TripAdds<Field extends keyof ConnectorTripStart> = AddedReplyField<ConnectorTripStart, Field>

type Trip = {
  startedBy?: string
  source: ConnectorConnectSource
  result: ConnectorTripResult | null
  ended: Promise<void>
}

// A client's wait returns before a paired connection's call deadline, and is asked again.
const WAIT_SLICE_MS = 45_000

// The newest trip per source, as connectConnector keeps one, and somebody else's it took the place of,
// which still says so; older ids answer "expired".
const trips = new Map<string, Trip>()

/** Starts a trip and answers its page once the host listens, or the trip's failure; `addAccess`
 *  says the trip added access as asked, which an older host never says. */
export async function startConnectorTrip(
  source: ConnectorConnectSource,
  client: Parameters<typeof connectConnector>[1],
  options: {
    switchAccount: boolean
    keepLogin?: KeepConnectLogin
    addAccess?: ConnectAddAccess
    returnTo?: ConnectReturnTo
    clientLoopback?: ClientLoopback
    startedBy?: string
  }
): Promise<BotSlackResult<ConnectorTripStart>> {
  let opened: (url: string) => void = () => {}
  const page = new Promise<string>((resolve) => {
    opened = resolve
  })
  const outcome = connectConnector(source, client, {
    ...options,
    openExternal: async (url) => opened(url)
  })
  const tripId = randomUUID()
  const { startedBy } = options
  const trip: Trip = { source, startedBy, result: null, ended: Promise.resolve() }
  trip.ended = outcome.then(async (result) => {
    // A teammate's goes on in their own browser, and only this computer hears how it ends.
    const end = startedBy && result.ok ? connectorReturnEnd(source, startedBy) : null
    trip.result = end ? await end : result
  })
  for (const [id, other] of trips) {
    if (other.source === source && (other.result || other.startedBy === startedBy)) {
      trips.delete(id)
    }
  }
  trips.set(tripId, trip)
  const first = await Promise.race([
    page.then((authorizeUrl) => ({ authorizeUrl })),
    outcome.then((result) => ({ result }))
  ])
  if ('authorizeUrl' in first) {
    return {
      ok: true,
      value: {
        tripId,
        authorizeUrl: first.authorizeUrl,
        ...(options.addAccess
          ? ({ addAccess: true as const } satisfies TripAdds<'addAccess'>)
          : {}),
        ...(options.returnTo === 'client' && options.clientLoopback
          ? ({ clientLoopback: true as const } satisfies TripAdds<'clientLoopback'>)
          : {})
      }
    }
  }
  trips.delete(tripId)
  return first.result.ok ? { ok: false, error: BOT_SLACK_DESKTOP_ERRORS.failed } : first.result
}

/** Whether no newer trip of its source took its place. */
export const isNewestConnectorTrip = (source: ConnectorConnectSource, tripId: string): boolean =>
  trips.get(tripId)?.source === source

/** Whether this very trip still waits: neither ended nor replaced. */
export const isConnectorTripOpen = (tripId: string): boolean => trips.get(tripId)?.result === null

/** Waits a slice for the trip to end; a replaced or unknown one, or somebody else's, has expired. */
export async function waitConnectorTrip(
  tripId: string,
  signal?: AbortSignal,
  startedBy?: string
): Promise<ConnectorTripWait> {
  const trip = trips.get(tripId)
  if (!trip || trip.startedBy !== startedBy) {
    return { state: 'done', result: { ok: false, error: 'expired' } }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const sliced = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, WAIT_SLICE_MS)
    signal?.addEventListener('abort', () => resolve(), { once: true })
  })
  await Promise.race([trip.ended, sliced])
  clearTimeout(timer)
  return trip.result ? { state: 'done', result: trip.result } : { state: 'waiting' }
}
