// A sign-in nothing could show in Orca's browser (a host with no browser of its own, and no paired computer
// showing it here) opens in this phone's browser instead, on a host that takes it back from here: Linear's
// and GitHub's through "Open Orca"'s link, which this phone hands to that host to redeem; Google's by paste.
import { useState } from 'react'
import { CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { readConnectionStatusProbe } from '../../transport/connection/runtime-status-probe'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BotToolPhoneSignIn } from '../tools/use-bot-tool-phone-sign-in'
import { useSignInLinkCopy } from '../tools/use-sign-in-link-copy'
import { connectCancel, connectRedeem, connectStart } from './bot-connector-account-operations'
import { slackCall } from './bot-slack-operations'
import { CANCELLED, EXPIRED, TRIP_MS, type HostTrip, type HostTripStart } from './connect-host-trip'
import { GOOGLE_LINK_HOSTS, openConnectorLink } from './connector-link'
import { awaitConnectorReturn, connectorReturnReachesTrip } from './connector-return-link'
import type { ConnectAsk } from './use-phone-connect-trip'

/** The trip again with its page in this phone's browser: "Open Orca" brings its link back to this
 *  phone, which hands it to the host to redeem as its own account, as the desktop does. */
async function beginConnectHere(
  client: RpcClient,
  source: 'linear' | 'github',
  switchAccount: boolean,
  current: () => boolean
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
  if (!current()) {
    return { ok: false, error: CANCELLED }
  }
  let stop = () => {}
  const returned = new Promise<string | null>((resolve) => {
    let settled = false
    const done = (token: string | null) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      leave()
      resolve(token)
    }
    const leave = awaitConnectorReturn(source, done)
    const timer = setTimeout(() => done(null), TRIP_MS)
    stop = () => done(null)
  })
  return {
    ok: true,
    trip: {
      url: started.value.authorizeUrl,
      // Opened in this phone's browser alone, so leaving or replacing the trip releases its listener and host fallback.
      own: true,
      cancel: () => {
        stop()
        void connectCancel.request(client, { source }).catch(() => {})
      },
      wait: async () => {
        const token = await returned
        if (token === null) {
          return { status: 'failed', error: EXPIRED }
        }
        const redeemed = await slackCall(
          () => connectRedeem.request(client, { source, result: token }),
          connectRedeem.interpret
        )
        return redeemed.ok
          ? { status: 'linked', link: redeemed.value }
          : { status: 'failed', error: redeemed.error }
      }
    }
  }
}

/** The sign-in moved to this phone's browser, on a host that takes it back from here; null keeps not-routed. */
export async function signInHere(
  client: RpcClient,
  ask: ConnectAsk,
  host: HostTrip,
  current: () => boolean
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
    return null
  }
  // A new trip without the host's loopback, which replaces the one started for Orca's browser.
  const started = await beginConnectHere(client, ask.source, ask.switchAccount, current)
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
