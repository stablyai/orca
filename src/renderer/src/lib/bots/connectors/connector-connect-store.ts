import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import type { PairedConnectorReturn } from './connector-return-host'
import { signedInOrcaAccount } from '@/lib/bots/connectors/signed-in-orca-account'
import type { BotSlackResult } from '#shared/connector-bot-slack-contract'
import {
  CONNECTOR_TRIP_SOURCES,
  type ConnectorConnectSource
} from '#shared/connectors/connector-cloud-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { ConnectorLinkedAccount } from '#shared/connectors/connector-connect-result'

/** `linked` carries what the trip linked; the account's state is refreshed before it shows. */
export type ConnectorConnectView =
  | { status: 'idle' }
  /** `allowUrl`: Microsoft's page where an admin allows Orca, for a person it stops. `starting`: a held
   *  Slack sign-in the host hasn't begun, so no page is open yet. */
  | { status: 'waiting'; allowUrl?: string; starting?: true }
  | { status: 'linked'; link: ConnectorLinkedAccount }
  | { status: 'failed'; error: string }

export const IDLE: ConnectorConnectView = { status: 'idle' }
/** `owner`: the surface that started the newest trip; `resume`: that owner, once its trip linked and
 *  until it takes the link to carry on from it. */
type Trip = {
  view: ConnectorConnectView
  latest: number
  owner: string | null
  resume: string | null
  /** The host was asked to begin the waiting trip; before that, a cancel would end another window's. */
  asked?: boolean
  /** The newest trip begun here on the host, by which alone it is cancelled there; unknown until its start is answered. */
  hostTrip?: string
  /** Teams: the start's place among the questions about Teams. */
  question?: number
  /** Where a client-returned trip begun here comes back. */
  paired?: PairedConnectorReturn
  redemption?: {
    request: number
    generation: number
    token: string
    result: Promise<BotSlackResult<ConnectorLinkedAccount>>
  }
}

const trips = new Map<string, Trip>()
const listeners = new Set<() => void>()
const tripKey = (hostId: ExecutionHostId, source: ConnectorConnectSource) => `${hostId}\0${source}`

export function tripOf(hostId: ExecutionHostId, source: ConnectorConnectSource): Trip {
  const key = tripKey(hostId, source)
  let trip = trips.get(key)
  if (!trip) {
    trip = { view: IDLE, latest: 0, owner: null, resume: null }
    trips.set(key, trip)
  }
  return trip
}

export function setConnectorTrip(trip: Trip, next: ConnectorConnectView): void {
  watchSignedInAccount()
  trip.view = next
  if (next.status !== 'waiting') {
    trip.asked = false
  }
  trip.resume = next.status === 'linked' ? trip.owner : null
  listeners.forEach((listener) => listener())
}

export function failWaitingConnectorTrip(trip: Trip, request: number, error: string): void {
  if (trip.latest === request && trip.view.status === 'waiting') {
    trip.latest++
    setConnectorTrip(trip, { status: 'failed', error })
  }
}

export function trackConnectorRedemption(
  trip: Trip,
  request: number,
  token: string,
  result: Promise<BotSlackResult<ConnectorLinkedAccount>>,
  generation = request
): Promise<BotSlackResult<ConnectorLinkedAccount>> {
  const settled = result.finally(() => {
    if (trip.redemption?.request === request) {
      trip.redemption = undefined
    }
  })
  trip.redemption = { request, generation, token, result: settled }
  return settled
}

export async function followConnectorRedemption(
  trip: Trip,
  active: NonNullable<Trip['redemption']>,
  token: string,
  retry: (generation: number) => Promise<BotSlackResult<ConnectorLinkedAccount>> | null
): Promise<BotSlackResult<ConnectorLinkedAccount>> {
  const redeemed = await active.result
  const next = trip.redemption
  const sameTrip =
    trip.latest === active.request ||
    (next?.request === trip.latest && next.generation === active.generation)
  return active.token !== token && !redeemed.ok && sameTrip
    ? (retry(active.generation) ?? redeemed)
    : redeemed
}

function readConnectorTrip(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource
): Trip | undefined {
  return trips.get(tripKey(hostId, source))
}

export function subscribeToConnectorTrips(listener: () => void): () => void {
  watchSignedInAccount()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useConnectorConnect(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  /** Reads only a trip this surface started (see `owner` in Trip): another's is idle here. */
  owner?: string
): ConnectorConnectView {
  return useSyncExternalStore(subscribeToConnectorTrips, () => {
    const trip = readConnectorTrip(hostId, source)
    return trip && (owner === undefined || trip.owner === owner) ? trip.view : IDLE
  })
}

let watching = false
let shownAccount: string | null = null

// A trip on this window's own host belongs to the Orca account that started it; another starts clean.
// Starts on first use, not import: state is pristine until then, and importers may mock the store.
function watchSignedInAccount(): void {
  if (watching) {
    return
  }
  watching = true
  shownAccount = signedInOrcaAccount()
  useAppStore.subscribe(() => {
    const account = signedInOrcaAccount()
    if (account === shownAccount) {
      return
    }
    shownAccount = account
    for (const source of CONNECTOR_TRIP_SOURCES) {
      const trip = trips.get(tripKey(LOCAL_EXECUTION_HOST_ID, source))
      if (trip) {
        trip.latest++
        trip.view = IDLE
        trip.asked = false
        trip.resume = null
      }
    }
    listeners.forEach((listener) => listener())
  })
}

/** Whether `owner`'s own trip linked and it hasn't carried on from it yet. */
export function hasConnectorResume(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  owner: string
): boolean {
  return readConnectorTrip(hostId, source)?.resume === owner
}

/** Takes `owner`'s linked trip, once: true only for the first call after its own trip linked. */
export function takeConnectorResume(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  owner: string
): boolean {
  const trip = readConnectorTrip(hostId, source)
  if (trip?.resume !== owner) {
    return false
  }
  trip.resume = null
  return true
}
