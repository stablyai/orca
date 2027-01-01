// A sign-in nothing could show in Orca's browser (a host with no browser of its own, and no paired computer
// showing it here) opens in this phone's browser instead, on a host that takes it back from here: Linear's
// and GitHub's through "Open Orca"'s link, which this phone hands to that host to redeem; Google's by paste.
import { useState } from 'react'
import { CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { CONNECTOR_CONNECT_CODE_PATTERN } from '#shared/connectors/connector-return-link-url'
import { readConnectionStatusProbe } from '../../transport/connection/runtime-status-probe'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BotToolPhoneSignIn } from '../tools/use-bot-tool-phone-sign-in'
import { useSignInLinkCopy } from '../tools/use-sign-in-link-copy'
import { connectCancel, connectRedeem, connectStart } from './bot-connector-account-operations'
import { slackCall } from './bot-slack-operations'
import { CANCELLED, EXPIRED, TRIP_MS, type HostTrip, type HostTripStart } from './connect-host-trip'
import { GOOGLE_LINK_HOSTS, openConnectorLink } from './connector-link'
import {
  awaitConnectorReturn,
  beginConnectorReturnRedeem,
  connectorReturnReachesTrip
} from './connector-return-link'
import type { ConnectAsk } from './use-phone-connect-trip'

/** The trip again with its page in this phone's browser: "Open Orca" brings its link back to this
 *  phone, which hands it to the host to redeem as its own account, as the desktop does. */
async function beginConnectHere(
  client: RpcClient,
  source: 'linear' | 'github',
  switchAccount: boolean,
  current: () => boolean,
  cancelled: () => boolean
): Promise<HostTripStart> {
  const started = await slackCall(
    () =>
      connectStart.request(
        client,
        { source, switchAccount, returnTo: 'client' },
        { failWhenDisconnected: true }
      ),
    connectStart.interpret
  )
  if (!started.ok) {
    return started
  }
  const { tripId, authorizeUrl } = started.value
  const cancelOnHost = () => void connectCancel.request(client, { source, tripId }).catch(() => {})
  if (!current()) {
    if (cancelled()) {
      cancelOnHost()
    }
    return { ok: false, error: CANCELLED }
  }
  let stopped = false
  const queued: string[] = []
  let wake: (() => void) | null = null
  const pulse = () => {
    const next = wake
    wake = null
    next?.()
  }
  const leave = awaitConnectorReturn(source, (token) => {
    // Reject malformed/stray tokens before they can touch the host or disturb this live trip.
    if (stopped || !CONNECTOR_CONNECT_CODE_PATTERN.test(token)) {
      return
    }
    if (!queued.includes(token) && queued.length < 8) {
      queued.push(token)
      pulse()
    }
  })
  const finish = () => {
    if (stopped) {
      return
    }
    stopped = true
    clearTimeout(timer)
    leave()
    pulse()
  }
  const timer = setTimeout(finish, TRIP_MS)
  const nextToken = (): Promise<string | null> => {
    if (queued.length > 0) {
      return Promise.resolve(queued.shift()!)
    }
    if (stopped) {
      return Promise.resolve(null)
    }
    return new Promise<string | null>((resolve) => {
      wake = () => resolve(queued.length > 0 ? queued.shift()! : null)
    })
  }
  return {
    ok: true,
    trip: {
      url: authorizeUrl,
      // Opened in this phone's browser alone, so leaving or replacing the trip releases its listener and host fallback.
      own: true,
      cancel: () => {
        finish()
        cancelOnHost()
      },
      wait: async () => {
        // Keep the waiter (and shell claim + resume-swap protection) alive through redemption so a
        // stray/stale link or mid-redeem app resume cannot abort or reload a live sign-in.
        while (!stopped && current()) {
          const token = await nextToken()
          if (token === null) {
            finish()
            return { status: 'failed', error: EXPIRED }
          }
          const endRedeem = beginConnectorReturnRedeem()
          let redeemed
          try {
            redeemed = await slackCall(
              () => connectRedeem.request(client, { source, result: token }),
              connectRedeem.interpret
            )
          } finally {
            endRedeem()
          }
          if (redeemed.ok) {
            finish()
            return { status: 'linked', link: redeemed.value }
          }
          if (
            !stopped &&
            current() &&
            (redeemed.error === 'expired' || redeemed.error === 'wrong_account')
          ) {
            // The host keeps its fallback alive after a refused foreign/stale code; stay waiting.
            continue
          }
          finish()
          return { status: 'failed', error: redeemed.error }
        }
        finish()
        return { status: 'failed', error: EXPIRED }
      }
    }
  }
}

/** The host supports phone sign-in, but this Orca Mobile shell predates connector return-link forwarding. */
export const CONNECT_UPDATE_MOBILE = 'update_mobile'

/** The sign-in moved to this phone's browser, on a host that takes it back from here; null keeps not-routed. */
export async function signInHere(
  client: RpcClient,
  ask: ConnectAsk,
  host: HostTrip,
  current: () => boolean,
  cancelled: () => boolean
): Promise<HostTripStart | null> {
  const capabilities = readConnectionStatusProbe(client)?.capabilities
  if (!capabilities?.includes(CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY)) {
    return null
  }
  if (ask.source === 'google') {
    // The host's flow keeps waiting on its loopback; only the page moves, and its address is pasted back.
    return openConnectorLink(host.url, GOOGLE_LINK_HOSTS) ? { ok: true, trip: host } : null
  }
  if (!connectorReturnReachesTrip()) {
    return { ok: false, error: CONNECT_UPDATE_MOBILE }
  }
  // A new trip without the host's loopback, which replaces the one started for Orca's browser.
  const started = await beginConnectHere(client, ask.source, ask.switchAccount, current, cancelled)
  if (!started.ok) {
    return started
  }
  if (!openConnectorLink(started.trip.url)) {
    started.trip.cancel()
    return null
  }
  return started
}

/** Google's page in this phone's browser, as a tool's paste-back sign-in: the host finishes with the address. */
export function usePastedGoogleSignIn(
  url: string | null,
  finish: ((address: string) => Promise<void>) | null,
  cancel: () => void
): BotToolPhoneSignIn {
  // Scoped to one attempt's URL and finish callback so retries start unlocked and late failures are dropped.
  const [state, setState] = useState<{
    url: string
    finish: (address: string) => Promise<void>
    finishing: boolean
    error: string | null
  } | null>(null)
  const sameAttempt =
    url !== null && finish !== null && state?.url === url && state.finish === finish
  const finishing = sameAttempt && state.finishing
  const error = sameAttempt ? state.error : null
  const linkCopy = useSignInLinkCopy(url)
  return {
    attempt: url ? { url, finishing } : null,
    failure: undefined,
    error,
    starting: false,
    start: () => {},
    finish: (address) => {
      if (!url || !finish || finishing) {
        return
      }
      const attemptUrl = url
      const attemptFinish = finish
      setState({ url: attemptUrl, finish: attemptFinish, finishing: true, error: null })
      // The trip's wait ends the page once the host signed in; a refused address spends nothing.
      attemptFinish(address).catch((caught: unknown) => {
        const message = caught instanceof Error && caught.message ? caught.message : String(caught)
        setState((current) =>
          current?.url === attemptUrl && current.finish === attemptFinish
            ? { url: attemptUrl, finish: attemptFinish, finishing: false, error: message }
            : current
        )
      })
    },
    openAgain: () => {
      if (url) {
        openConnectorLink(url, GOOGLE_LINK_HOSTS)
      }
    },
    cancel,
    ...linkCopy
  }
}
