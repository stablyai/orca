// One "Connect Linear" / "Connect GitHub" / Sign in with Slack trip per host and source, as every setup surface sees it.
// The host runs the trip as its own Orca account; this window opens its page in this computer's
// regular browser (returning via an `orca://` deep link) or in the server's own Orca browser tab.
import { beginConnectorAttempt, type ConnectorAttempt } from './connector-connect-attempt'
import { refreshAfterConnectorConnect } from './connector-connect-refresh'
import {
  CONNECTOR_TRIP_CANCELLED as CANCELLED,
  CONNECTOR_TRIP_EXPIRED as EXPIRED,
  connectorTripCalls,
  teamsLinkMeStart,
  teamsSetupStart,
  waitForConnectorTrip,
  type ConnectorTripCalls
} from '@/lib/bot-connector-host-calls'
import { nextTeamsQuestion, noteTeamsRefusal } from '@/lib/bots/connectors/bot-teams-state'
import { botHostHasPageBot, openBotHostPage } from '@/lib/bots/hosts/bot-host-page'
import { CONNECT_NO_BOT, CONNECT_NOT_ROUTED } from '@/lib/host-copy/bot-host-copy'
import type { BotRef } from '@/lib/bot-hosts'
import type { HttpLinkDestination } from '@/lib/browser/navigation/http-link-routing'
import { openConnectorPageIn } from './connector-page-browser-open'
import type { ConnectorBrowser } from './connector-page-browser-policy'
import { openConnectorLoopback } from '@/lib/connector-loopback-relay'
import {
  cancelPairedConnectorReturn,
  CONNECTOR_TRIP_MS,
  connectorReturnHost,
  forgetPairedConnectorReturn,
  hasConnectorReturnHost,
  isCurrentPairedConnectorReturn,
  rememberConnectorReturnHost,
  resolvePairedConnectorReturn,
  type PairedConnectorReturn
} from './connector-return-host'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  BOT_SLACK_SIGN_IN_OFF
} from '#shared/connector-bot-slack-contract'
import type { BotSlackResult } from '#shared/connector-bot-slack-contract'
import type {
  ConnectorConnectSource,
  ConnectorSignInSource
} from '#shared/connectors/connector-cloud-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { CONNECTOR_CONNECT_CODE_PATTERN } from '#shared/connectors/connector-return-link-url'
import type { SlackPersonLink } from '#shared/rpc-contract/bots-connector-setup-params'
import type { ConnectorLinkedAccount } from '#shared/connectors/connector-connect-result'

import {
  IDLE,
  failWaitingConnectorTrip,
  followConnectorRedemption,
  setConnectorTrip,
  subscribeToConnectorTrips,
  trackConnectorRedemption,
  tripOf
} from './connector-connect-store'

export {
  hasConnectorResume,
  useConnectorConnect,
  type ConnectorConnectView
} from './connector-connect-store'

const FAILED = { ok: false, error: BOT_SLACK_DESKTOP_ERRORS.failed } as const

async function settle(
  attempt: ConnectorAttempt,
  result: BotSlackResult<ConnectorLinkedAccount>
): Promise<void> {
  const { hostId, source, trip } = attempt
  if (!result.ok) {
    // Another account's sign-in starts a new count, so an older refusal never speaks for it.
    if (attempt.isCurrent()) {
      if (source === 'teams') {
        noteTeamsRefusal(hostId, result.error, trip.question)
      }
      const error = result.error
      setConnectorTrip(trip, error === CANCELLED ? IDLE : { status: 'failed', error })
    }
    return
  }
  await refreshAfterConnectorConnect(source, hostId, result.value)
  if (attempt.isCurrent()) {
    setConnectorTrip(trip, { status: 'linked', link: result.value })
  }
}

type StartConnectOptions = {
  switchAccount?: boolean
  bot?: BotRef
  destination?: ConnectorBrowser
  /** The surface starting it, which alone carries on once it links (see useResumeAfterConnect). */
  owner?: string
  /** Where the page opened, e.g. so a dialog in front of Orca's browser can step aside. */
  onOpened?: (destination: HttpLinkDestination) => void
  /** GitHub: the trip adds access, for `workspace` if named (see ConnectorConnectStartRequest). */
  addAccess?: { workspace?: string }
  /** Slack: whom alone the trip may link. */
  slackLink?: SlackPersonLink
  /** A host too old to add access, or to return it to this browser: no sign-in page opens. */
  onOlderHost?: () => void
}

/**
 * Starts the host's trip and opens its page; `switchAccount` is "Not you?", which lets the person
 * pick another account. `bot` lends its workspace for a server's page.
 */
export function startConnectorConnect(
  hostId: ExecutionHostId,
  source: ConnectorSignInSource,
  options: StartConnectOptions = {}
): Promise<void> {
  return startTrip(
    hostId,
    source,
    (pairingRevision) =>
      connectorTripCalls(hostId, source, pairingRevision, options.slackLink).start,
    options
  )
}

/** Starts Microsoft's sign-in for `botId`: it begins or goes on with the setup in that person's company. */
export function startTeamsSetup(
  hostId: ExecutionHostId,
  botId: string,
  options: StartConnectOptions = {}
): Promise<void> {
  return startTrip(
    hostId,
    'teams',
    (pairingRevision) => teamsSetupStart(hostId, botId, pairingRevision),
    options
  )
}

/** Starts the sign-in "Link Orca account" in Teams asks for, which links that person to this computer's account. */
export function startTeamsLinkMe(pressed: string, owner: string): Promise<void> {
  return startTrip(
    LOCAL_EXECUTION_HOST_ID,
    'teams',
    () => teamsLinkMeStart(LOCAL_EXECUTION_HOST_ID, pressed),
    { destination: 'regular', owner }
  )
}

/** A cloud that holds the sign-in to one person names their workspace in Slack's address. An older one, or
 *  an older computer's start, would link whoever signs in: its page is never opened. */
const linksAnybody = (slackLink: SlackPersonLink | undefined, authorizeUrl: string): boolean =>
  slackLink !== undefined && !URL.parse(authorizeUrl)?.searchParams.get('team')

async function startTrip(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  startOf: (pairingRevision?: number) => ConnectorTripCalls['start'],
  options: StartConnectOptions
): Promise<void> {
  const attempt = beginConnectorAttempt(hostId, source)
  const { trip } = attempt
  cancelPairedConnectorReturn(source, hostId)
  trip.paired = undefined
  trip.owner = options.owner ?? null
  trip.question = source === 'teams' ? nextTeamsQuestion() : undefined
  setConnectorTrip(trip, { status: 'waiting', ...(options.slackLink ? { starting: true } : {}) })
  await attempt.run(() => runTrip(attempt, startOf, options))
}

async function runTrip(
  attempt: ConnectorAttempt,
  startOf: (pairingRevision?: number) => ConnectorTripCalls['start'],
  options: StartConnectOptions
): Promise<void> {
  const { hostId, source, trip } = attempt
  const { bot, destination } = options
  const pairedReturn =
    destination === 'regular' && hostId !== LOCAL_EXECUTION_HOST_ID
      ? attempt.ifCurrent(await preparePairedReturn(attempt, options))
      : undefined
  const calls = connectorTripCalls(hostId, source, pairedReturn?.pairingRevision)
  const listener = attempt.listener()
  trip.asked = true
  trip.hostTrip = undefined
  const started = await startOf(pairedReturn?.pairingRevision)(
    options.switchAccount === true,
    options.addAccess,
    pairedReturn ? 'client' : undefined,
    listener ? { port: listener.port, nonce: listener.nonce } : undefined
  )
  if (!attempt.isCurrent()) {
    // Cancelled before the host had begun it, which it then did; a newer start replaces it by itself.
    // Only a computer that takes `slackLink` surely ends this one trip, not another window's newer one.
    if (started.ok && options.slackLink && trip.view.status !== 'waiting') {
      void calls.cancel(started.value.tripId)
    }
    return
  }
  if (!started.ok) {
    await settle(attempt, started)
    return
  }
  const { tripId, authorizeUrl } = started.value
  if (options.addAccess && started.value.addAccess !== true) {
    void calls.cancel(tripId)
    setConnectorTrip(trip, IDLE)
    options.onOlderHost?.()
    return
  }
  if (linksAnybody(options.slackLink, authorizeUrl)) {
    void calls.cancel(tripId)
    await settle(attempt, { ok: false, error: BOT_SLACK_SIGN_IN_OFF })
    return
  }
  trip.hostTrip = tripId
  if (options.slackLink) {
    setConnectorTrip(trip, { status: 'waiting' })
  }
  if (started.value.clientLoopback !== true) {
    attempt.closeListener()
  }
  if (started.value.allowUrl) {
    setConnectorTrip(trip, { status: 'waiting', allowUrl: started.value.allowUrl })
  }
  const chosenBrowser =
    bot || (destination === 'regular' && (hostId === LOCAL_EXECUTION_HOST_ID || pairedReturn))
      ? destination
      : undefined
  const opened = chosenBrowser
    ? attempt.ifCurrent(
        await openInChosenBrowser(attempt, chosenBrowser, authorizeUrl, bot, pairedReturn)
      )
    : openBotHostPage(hostId, authorizeUrl, { bot, local: 'system' })
  if (opened === 'unrouted') {
    forgetPairedConnectorReturn(source, pairedReturn)
    void calls.cancel(tripId)
    // The host's last bot may have gone mid-trip: then no reconnect helps, a bot does.
    const error =
      chosenBrowser === 'regular' || chosenBrowser === 'local'
        ? FAILED.error
        : botHostHasPageBot(hostId)
          ? CONNECT_NOT_ROUTED
          : CONNECT_NO_BOT
    await settle(attempt, { ok: false, error })
    return
  }
  options.onOpened?.(opened)
  if (!pairedReturn) {
    rememberConnectorReturnHost(source, hostId)
  }
  await followTripToItsEnd(attempt, calls, tripId, pairedReturn)
}

/** Where a sign-in for another host comes back to this computer: undefined on a host too old for it. */
async function preparePairedReturn(
  attempt: ConnectorAttempt,
  options: StartConnectOptions
): Promise<PairedConnectorReturn | undefined> {
  const resolved = attempt.ifCurrent(
    await resolvePairedConnectorReturn(attempt.hostId, Boolean(options.bot), FAILED.error)
  )
  if (!resolved.ok) {
    const older = resolved.olderHost ? options.onOlderHost : undefined
    await settle(attempt, older ? { ok: false, error: CANCELLED } : resolved)
    older?.()
    return attempt.end()
  }
  if (resolved.value) {
    attempt.holdListener(await openConnectorLoopback(CONNECTOR_TRIP_MS))
  }
  return resolved.value
}

async function openInChosenBrowser(
  attempt: ConnectorAttempt,
  destination: ConnectorBrowser,
  authorizeUrl: string,
  bot: BotRef | undefined,
  pairedReturn: PairedConnectorReturn | undefined
): Promise<HttpLinkDestination | 'unrouted'> {
  const { source, trip } = attempt
  // The browser can return a link before its open call reports back.
  if (pairedReturn) {
    const listener = attempt.handOverListener()
    rememberConnectorReturnHost(source, pairedReturn, listener?.cancel)
    trip.paired = pairedReturn
    listener?.watch(
      async (code) => ({
        ok: (await redeemConnectorLink(source, code, undefined, pairedReturn)).ok
      }),
      () => {
        forgetPairedConnectorReturn(source, pairedReturn)
        failWaitingConnectorTrip(trip, attempt.request, EXPIRED)
      }
    )
  }
  const controller = new AbortController()
  const unsubscribe = subscribeToConnectorTrips(() => {
    if (!attempt.isCurrent()) {
      controller.abort()
    }
  })
  const opening = openConnectorPageIn(destination, bot ?? null, authorizeUrl, controller.signal, {
    keepView: source === 'linear' || source === 'discord'
  })
  const didOpen = await waitForPromiseWithSignal(opening, controller.signal)
    .catch(() => false)
    .finally(unsubscribe)
  if (!didOpen) {
    return 'unrouted'
  }
  return destination === 'regular' ? 'system-browser' : 'orca-browser'
}

/** Waits for the host to report the end. A sign-in that succeeded counts even after the attempt was replaced. */
async function followTripToItsEnd(
  attempt: ConnectorAttempt,
  calls: ReturnType<typeof connectorTripCalls>,
  tripId: string,
  pairedReturn: PairedConnectorReturn | undefined
): Promise<void> {
  const { source, trip } = attempt
  const result = await waitForConnectorTrip(
    calls,
    tripId,
    attempt.isCurrent,
    Date.now() + CONNECTOR_TRIP_MS
  )
  if (!result.ok) {
    if (pairedReturn && result.error !== CANCELLED) {
      forgetPairedConnectorReturn(source, pairedReturn)
    }
    await settle(attempt, result)
    return
  }
  if (result.value !== null) {
    forgetPairedConnectorReturn(source, pairedReturn)
    await settle(attempt, { ok: true, value: result.value })
    return
  }
  // No loopback on the host: the trip ends at the client loopback or "Open Orca", or expires.
  setTimeout(
    () => {
      forgetPairedConnectorReturn(source, pairedReturn)
      if (attempt.isCurrent()) {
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
  source: ConnectorSignInSource,
  unlink: () => Promise<BotSlackResult<undefined>>,
  options: Omit<StartConnectOptions, 'switchAccount'> = {}
): Promise<void> {
  const attempt = beginConnectorAttempt(hostId, source)
  const { trip } = attempt
  cancelPairedConnectorReturn(source, hostId)
  trip.owner = options.owner ?? null
  setConnectorTrip(trip, { status: 'waiting' })
  const unlinked = await unlink().catch(() => FAILED)
  await refreshAfterConnectorConnect(source, hostId)
  if (!attempt.isCurrent()) {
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
  result: string,
  generation?: number,
  expected?: PairedConnectorReturn
): Promise<BotSlackResult<ConnectorLinkedAccount>> {
  const route = expected ?? connectorReturnHost(source)
  const expired = { ok: false, error: EXPIRED } as const
  if (route === null) {
    return expired
  }
  const hostId = typeof route === 'string' ? route : route.hostId
  const pairingRevision = typeof route === 'string' ? undefined : route.pairingRevision
  const trip = tripOf(hostId, source)
  const pending = trip.latest
  const current = typeof route === 'string' || (await isCurrentPairedConnectorReturn(source, route))
  if (trip.redemption?.request === trip.latest) {
    return followConnectorRedemption(trip, trip.redemption, result, (activeGeneration) =>
      hasConnectorReturnHost(source, route)
        ? redeemConnectorLink(source, result, activeGeneration, expected)
        : null
    )
  }
  if (!current || trip.latest !== pending) {
    if (connectorReturnHost(source) === null || expected) {
      failWaitingConnectorTrip(trip, pending, EXPIRED)
    }
    return expired
  }
  const attempt = beginConnectorAttempt(hostId, source)
  trip.paired = typeof route === 'string' ? undefined : route
  trip.asked = true
  setConnectorTrip(trip, { status: 'waiting' })
  const redemption = connectorTripCalls(hostId, source, pairingRevision)
    .redeem(result)
    .then(async (redeemed) => {
      if (redeemed.ok && typeof route !== 'string') {
        forgetPairedConnectorReturn(source, route)
      }
      await settle(attempt, redeemed)
      return redeemed
    })
  return trackConnectorRedemption(trip, attempt.request, result, redemption, generation)
}

// Said only once the cloud took the link for this account; any other may be of somebody else's.
const TEAMS_SETUP_REFUSALS: ReadonlySet<string> = new Set(['not_the_maker', 'not_a_member'])

/**
 * Teams' "Open Orca". One that ends no sign-in begun here is ignored and changes nothing: it may be
 * somebody else's. Null then.
 */
export async function redeemTeamsLink(
  result: string
): Promise<{ hostId: ExecutionHostId; link: ConnectorLinkedAccount } | null> {
  const route = connectorReturnHost('teams')
  if (
    route === null ||
    !CONNECTOR_CONNECT_CODE_PATTERN.test(result) ||
    (typeof route !== 'string' && !(await isCurrentPairedConnectorReturn('teams', route)))
  ) {
    return null
  }
  const paired = typeof route === 'string' ? undefined : route
  const hostId = typeof route === 'string' ? route : route.hostId
  const trip = tripOf(hostId, 'teams')
  const pending = trip.latest
  const redeemed = await connectorTripCalls(hostId, 'teams', paired?.pairingRevision).redeem(result)
  const waiting = trip.view.status === 'waiting'
  if (
    trip.latest !== pending ||
    (!redeemed.ok && !(waiting && TEAMS_SETUP_REFUSALS.has(redeemed.error)))
  ) {
    return null
  }
  forgetPairedConnectorReturn('teams', paired)
  await settle(beginConnectorAttempt(hostId, 'teams'), redeemed)
  return redeemed.ok ? { hostId, link: redeemed.value } : null
}

/** Ends the trip; the browser tab is left as is, and its return is no longer listened for. With
 *  `owner`, only a trip that surface started. */
export function cancelConnectorConnect(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  owner?: string
): void {
  const trip = tripOf(hostId, source)
  if (owner !== undefined && trip.owner !== owner) {
    return
  }
  // One the host hasn't begun is ended once it has (runTrip); by now it would end another window's.
  const waiting = trip.view.status === 'waiting' && !trip.view.starting && trip.asked
  const redeeming = trip.redemption?.request === trip.latest
  trip.latest++
  setConnectorTrip(trip, IDLE)
  const { paired, hostTrip } = trip
  trip.paired = undefined
  // The host's trip and its way back are another window's when none waits here, or a newer one began there.
  if (!waiting || (paired && !hasConnectorReturnHost(source, paired))) {
    return
  }
  forgetPairedConnectorReturn(source, paired)
  // "Open Orca" after a reload: the host finishes redeeming; an id-less cancel could end another window's trip.
  if (redeeming && hostTrip === undefined) {
    return
  }
  void connectorTripCalls(hostId, source, paired?.pairingRevision).cancel(hostTrip)
}
