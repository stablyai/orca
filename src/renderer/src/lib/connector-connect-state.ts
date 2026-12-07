// One "Connect Linear" / "Connect GitHub" / Sign in with Slack trip per host and source, as every setup surface sees it.
// The host runs the trip as its own Orca account; this window opens its page where the host's
// return reaches (a server's own page in Orca's browser) and waits on the host for its end.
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
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { BotRef } from './bot-hosts'
import type { HttpLinkDestination } from './browser/navigation/http-link-routing'
import { openConnectorPageIn } from './connector-page-browser-open'
import type { ConnectorBrowser } from './connector-page-browser-policy'
import {
  cancelPairedConnectorReturn,
  CONNECTOR_TRIP_MS,
  connectorReturnHost,
  forgetPairedConnectorReturn,
  isCurrentPairedConnectorReturn,
  rememberConnectorReturnHost,
  type PairedConnectorReturn
} from './connector-return-host'
import { CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { BotSlackResult } from '../../../shared/connector-bot-slack-contract'
import type { ConnectorConnectSource } from '../../../shared/connectors/connector-cloud-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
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
  tripOf
} from './connector-connect-store'

export {
  hasConnectorResume,
  useConnectorConnect,
  type ConnectorConnectView
} from './connector-connect-store'

const EXPIRED: ConnectorConnectError = 'expired'
// A trip this window ended, or replaced with a newer one: no error to show.
const CANCELLED = 'cancelled'
// A dropped connection to the host retries the wait this often; the trip lives there until it expires.
const RETRY_MS = 2_000
const FAILED = { ok: false, error: BOT_SLACK_DESKTOP_ERRORS.failed } as const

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
      const error = result.error
      setConnectorTrip(trip, error === CANCELLED ? IDLE : { status: 'failed', error })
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
  tripId: string,
  calls: ReturnType<typeof connectorTripCalls>
): Promise<BotSlackResult<ConnectorConnectRedeem | null>> {
  const until = Date.now() + CONNECTOR_TRIP_MS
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
  let pairedReturn: PairedConnectorReturn | undefined
  if (bot && destination === 'regular' && hostId !== LOCAL_EXECUTION_HOST_ID) {
    try {
      const host = parseRoutableExecutionHostId(hostId)
      if (host?.kind !== 'runtime') {
        throw new Error(FAILED.error)
      }
      const pairingRevision = getRuntimeEnvironmentRevision(host.environmentId)
      await assertRuntimeEnvironmentCapability(
        host.environmentId,
        CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY,
        CONNECT_UPDATE_HOST
      )
      if (
        pairingRevision === undefined ||
        pairingRevision !== getRuntimeEnvironmentRevision(host.environmentId)
      ) {
        throw new Error(FAILED.error)
      }
      pairedReturn = { hostId: host.id, pairingRevision, expiresAt: Date.now() + CONNECTOR_TRIP_MS }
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
  const calls = connectorTripCalls(hostId, source, pairedReturn?.pairingRevision)
  const started = await calls.start(
    options.switchAccount === true,
    options.addAccess,
    pairedReturn ? 'client' : undefined
  )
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
    if (pairedReturn) {
      rememberConnectorReturnHost(source, pairedReturn)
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
    if (pairedReturn) {
      forgetPairedConnectorReturn(source, pairedReturn)
    }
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
  if (!pairedReturn) {
    rememberConnectorReturnHost(source, hostId)
  }
  const result = await waitOnHost(hostId, source, request, started.value.tripId, calls)
  if (!result.ok) {
    if (pairedReturn && result.error !== CANCELLED) {
      forgetPairedConnectorReturn(source, pairedReturn)
    }
    await settle(hostId, source, request, result)
    return
  }
  if (result.value !== null) {
    if (pairedReturn) {
      forgetPairedConnectorReturn(source, pairedReturn)
    }
    await settle(hostId, source, request, { ok: true, value: result.value })
    return
  }
  // No loopback on the host: the trip ends at "Open Orca", which comes back as a deep link, or not.
  setTimeout(
    () => {
      if (pairedReturn) {
        forgetPairedConnectorReturn(source, pairedReturn)
      }
      if (request === trip.latest) {
        setConnectorTrip(trip, { status: 'failed', error: EXPIRED })
      }
    },
    pairedReturn ? Math.max(0, pairedReturn.expiresAt - Date.now()) : CONNECTOR_TRIP_MS
  )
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
  const route = connectorReturnHost(source)
  if (
    route === null ||
    (typeof route !== 'string' && !(await isCurrentPairedConnectorReturn(source, route)))
  ) {
    return { ok: false, error: EXPIRED }
  }
  const hostId = typeof route === 'string' ? route : route.hostId
  const pairingRevision = typeof route === 'string' ? undefined : route.pairingRevision
  const trip = tripOf(hostId, source)
  const request = ++trip.latest
  setConnectorTrip(trip, { status: 'waiting' })
  const redeemed = await connectorTripCalls(hostId, source, pairingRevision).redeem(result)
  if (redeemed.ok && typeof route !== 'string') {
    forgetPairedConnectorReturn(source, route)
  }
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
  void connectorTripCalls(hostId, source, cancelPairedConnectorReturn(source, hostId)).cancel()
}
