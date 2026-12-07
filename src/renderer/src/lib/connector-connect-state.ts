// One "Connect Linear" / "Connect GitHub" / Sign in with Slack trip per host and source, as every setup surface sees it.
// The host runs the trip as its own Orca account; this window opens its page where the host's
// return reaches (a server's own page in Orca's browser) and waits on the host for its end.
import { useEffect } from 'react'
import { refreshBotGitHub } from './bot-github-state'
import { refreshBotLinear } from './bot-linear-state'
import { refreshConnectorLinks } from './connector-links-state'
import { connectorTripCalls } from './bot-connector-host-calls'
import { botHostHasPageBot, openBotHostPage } from './bot-host-page'
import {
  CONNECT_NO_BOT,
  CONNECT_NOT_ROUTED,
  CONNECT_UPDATE_HOST
} from '@/components/bots/bot-host-copy'
import { assertRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { botHostTarget, type BotRef } from './bot-hosts'
import type { HttpLinkDestination } from './browser/navigation/http-link-routing'
import { openConnectorPageIn } from './connector-page-browser-open'
import type { ConnectorBrowser } from './connector-page-browser-policy'
import { CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { BotSlackResult } from '../../../shared/connector-bot-slack-contract'
import type { ConnectorConnectSource } from '../../../shared/connectors/connector-cloud-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type {
  ConnectorConnectError,
  ConnectorConnectRedeem
} from '../../../../cloud/packages/connector-contract/src/connect-messages'

import {
  IDLE,
  setConnectorTrip,
  subscribeToConnectorTrips,
  takeConnectorResume,
  tripOf,
  useConnectorConnect,
  type ConnectorConnectView
} from './connector-connect-store'

export {
  hasConnectorResume,
  takeConnectorResume,
  useConnectorConnect,
  type ConnectorConnectView
} from './connector-connect-store'

const EXPIRED: ConnectorConnectError = 'expired'
// A trip this window ended, or replaced with a newer one: no error to show.
const CANCELLED = 'cancelled'
// The cloud's connect session and its "Open Orca" result live this long.
const TRIP_MS = 10 * 60_000
// A dropped connection to the host retries the wait this often; the trip lives there until it expires.
const RETRY_MS = 2_000
const FAILED = { ok: false, error: BOT_SLACK_DESKTOP_ERRORS.failed } as const

// The host of the newest trip per source, which alone redeems an "Open Orca" link.
const fallbackHost = new Map<ConnectorConnectSource, ExecutionHostId>()

// What a trip's link changes on the host: its linked accounts, and Linear's or GitHub's own state.
const REFRESH: Record<ConnectorConnectSource, (hostId: ExecutionHostId) => Promise<unknown>> = {
  linear: (hostId) => Promise.all([refreshBotLinear(hostId), refreshConnectorLinks(hostId)]),
  github: (hostId) => Promise.all([refreshBotGitHub(hostId), refreshConnectorLinks(hostId)]),
  slack: refreshConnectorLinks
}

async function settle(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  request: number,
  result: BotSlackResult<ConnectorConnectRedeem>
): Promise<void> {
  const trip = tripOf(hostId, source)
  if (!result.ok) {
    if (request === trip.latest) {
      setConnectorTrip(
        trip,
        result.error === CANCELLED ? IDLE : { status: 'failed', error: result.error }
      )
    }
    return
  }
  await REFRESH[source](hostId)
  if (request === trip.latest) {
    setConnectorTrip(trip, { status: 'linked', link: result.value })
  }
}

/** Waits on the host, slice by slice, until the trip ends or a newer one replaces it here. */
async function waitOnHost(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  request: number,
  tripId: string
): Promise<BotSlackResult<ConnectorConnectRedeem | null>> {
  const calls = connectorTripCalls(hostId, source)
  const until = Date.now() + TRIP_MS
  while (request === tripOf(hostId, source).latest) {
    const waited = await calls.wait(tripId).catch(() => null)
    if (waited?.state === 'done') {
      return waited.result
    }
    if (Date.now() > until) {
      return { ok: false, error: EXPIRED }
    }
    if (!waited) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }
  return { ok: false, error: CANCELLED }
}

/**
 * Starts the host's trip and opens its page; `switchAccount` is "Not you?", which lets the person
 * pick another account. `bot` lends its workspace for a server's page.
 */
export async function startConnectorConnect(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  options: {
    switchAccount?: boolean
    bot?: BotRef
    destination?: ConnectorBrowser
    /** The surface starting it, which alone carries on once it links (see useResumeAfterConnect). */
    owner?: string
    /** Where the page opened, e.g. so a dialog in front of Orca's browser can step aside. */
    onOpened?: (destination: HttpLinkDestination) => void
    /** GitHub: the trip adds access, for `workspace` if named (see ConnectorConnectStartRequest). */
    addAccess?: { workspace?: string }
    /** A host too old to add access: the trip is dropped before its page opens. */
    onOlderHost?: () => void
  } = {}
): Promise<void> {
  const trip = tripOf(hostId, source)
  const request = ++trip.latest
  trip.owner = options.owner ?? null
  setConnectorTrip(trip, { status: 'waiting' })
  const { bot, destination } = options
  let returnTo: 'client' | undefined
  if (bot && destination === 'regular' && hostId !== LOCAL_EXECUTION_HOST_ID) {
    try {
      const target = botHostTarget(hostId)
      if (target.kind === 'environment') {
        await assertRuntimeEnvironmentCapability(
          target.environmentId,
          CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY,
          CONNECT_UPDATE_HOST
        )
        returnTo = 'client'
      }
    } catch (error) {
      await settle(hostId, source, request, {
        ok: false,
        error:
          error instanceof Error && error.message === CONNECT_UPDATE_HOST
            ? CONNECT_UPDATE_HOST
            : FAILED.error
      })
      return
    }
    if (request !== trip.latest) {
      return
    }
  }
  const calls = connectorTripCalls(hostId, source)
  const started = await calls.start(options.switchAccount === true, options.addAccess, returnTo)
  if (!started.ok) {
    await settle(hostId, source, request, started)
    return
  }
  // A newer start replaced this one on the host meanwhile: its trip is not ours to cancel.
  if (options.addAccess && started.value.addAccess !== true) {
    if (request === trip.latest) {
      void calls.cancel()
      setConnectorTrip(trip, IDLE)
      options.onOlderHost?.()
    }
    return
  }
  let opened: HttpLinkDestination | 'unrouted'
  if (bot && destination) {
    if (request !== trip.latest) {
      return
    }
    // The browser can return a link before its open call reports back.
    if (returnTo) {
      fallbackHost.set(source, hostId)
    }
    const controller = new AbortController()
    const abortIfReplaced = (): void => {
      if (request !== trip.latest) {
        controller.abort()
      }
    }
    const unsubscribe = subscribeToConnectorTrips(abortIfReplaced)
    const opening = openConnectorPageIn(
      destination,
      bot,
      started.value.authorizeUrl,
      controller.signal,
      { keepView: source === 'linear' }
    )
    const didOpen = await waitForPromiseWithSignal(opening, controller.signal)
      .catch(() => false)
      .finally(unsubscribe)
    if (request !== trip.latest) {
      return
    }
    opened = didOpen ? (destination === 'regular' ? 'system-browser' : 'orca-browser') : 'unrouted'
  } else {
    opened = openBotHostPage(hostId, started.value.authorizeUrl, { bot, local: 'system' })
  }
  if (opened === 'unrouted') {
    void calls.cancel()
    // The host's last bot may have gone mid-trip: then no reconnect helps, a bot does.
    const error =
      bot && (destination === 'regular' || destination === 'local')
        ? FAILED.error
        : botHostHasPageBot(hostId)
          ? CONNECT_NOT_ROUTED
          : CONNECT_NO_BOT
    await settle(hostId, source, request, { ok: false, error })
    return
  }
  options.onOpened?.(opened)
  fallbackHost.set(source, hostId)
  const result = await waitOnHost(hostId, source, request, started.value.tripId)
  if (!result.ok) {
    await settle(hostId, source, request, result)
    return
  }
  if (result.value !== null) {
    await settle(hostId, source, request, { ok: true, value: result.value })
    return
  }
  // No loopback on the host: the trip ends at "Open Orca", which comes back as a deep link, or not.
  setTimeout(() => {
    if (request === trip.latest) {
      setConnectorTrip(trip, { status: 'failed', error: EXPIRED })
    }
  }, TRIP_MS)
}

/**
 * "Not you?": unlinks the account shown, then starts a trip that lets the owner pick another. The old
 * identity never shows again, even if that trip is cancelled.
 */
export async function connectAnotherAccount(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  unlink: () => Promise<BotSlackResult<undefined>>,
  options: Omit<Parameters<typeof startConnectorConnect>[2] & object, 'switchAccount'> = {}
): Promise<void> {
  const trip = tripOf(hostId, source)
  const request = ++trip.latest
  trip.owner = options.owner ?? null
  setConnectorTrip(trip, { status: 'waiting' })
  const unlinked = await unlink().catch(() => FAILED)
  await REFRESH[source](hostId)
  if (request !== trip.latest) {
    return
  }
  if (!unlinked.ok) {
    setConnectorTrip(trip, { status: 'failed', error: unlinked.error })
    return
  }
  await startConnectorConnect(hostId, source, { ...options, switchAccount: true })
}

/** The "Open Orca" fallback's result, redeemed at once on the host whose trip it ended. */
export async function redeemConnectorLink(
  source: ConnectorConnectSource,
  result: string
): Promise<BotSlackResult<ConnectorConnectRedeem>> {
  const hostId = fallbackHost.get(source) ?? LOCAL_EXECUTION_HOST_ID
  const trip = tripOf(hostId, source)
  const request = ++trip.latest
  setConnectorTrip(trip, { status: 'waiting' })
  const redeemed = await connectorTripCalls(hostId, source).redeem(result)
  await settle(hostId, source, request, redeemed)
  return redeemed
}

/** Ends the trip; the browser tab is left as is, and its return is no longer listened for. */
export function cancelConnectorConnect(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource
): void {
  const trip = tripOf(hostId, source)
  trip.latest++
  setConnectorTrip(trip, IDLE)
  void connectorTripCalls(hostId, source).cancel()
}

/**
 * A setup surface's sign-in trip: `start` and `anotherAccount` run it as `owner`, `onStepAside` runs
 * when its page opens in Orca's browser (behind the surface), and `onLinked` runs once when that trip,
 * and no other, links, so the surface carries on without a second click.
 */
export function useResumeAfterConnect(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  {
    owner,
    onLinked,
    onStepAside,
    away = false
  }: {
    owner: string
    onLinked: (link: ConnectorConnectRedeem) => void
    onStepAside?: () => void
    /** Stepped aside: carries on once back in view (coming back may mount the surface anew). */
    away?: boolean
  }
): {
  connect: ConnectorConnectView
  start: (options?: {
    switchAccount?: boolean
    bot?: BotRef
    destination?: ConnectorBrowser
  }) => Promise<void>
  anotherAccount: (unlink: () => Promise<BotSlackResult<undefined>>, bot?: BotRef) => Promise<void>
} {
  const connect = useConnectorConnect(hostId, source)
  useEffect(() => {
    if (!away && connect.status === 'linked' && takeConnectorResume(hostId, source, owner)) {
      onLinked(connect.link)
    }
  })
  const onOpened = (destination: HttpLinkDestination): void => {
    if (destination === 'orca-browser') {
      onStepAside?.()
    }
  }
  return {
    connect,
    start: (options = {}) => startConnectorConnect(hostId, source, { ...options, owner, onOpened }),
    anotherAccount: (unlink, bot) =>
      connectAnotherAccount(hostId, source, unlink, { bot, owner, onOpened })
  }
}
