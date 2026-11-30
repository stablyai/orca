// A sign-in nothing could show in Orca's browser (a host with no browser of its own, and no paired computer
// showing it here) opens in this phone's browser instead, on a host that takes it back from here: Linear's
// and GitHub's through "Open Orca"'s link, which this phone hands to that host to redeem; Google's by paste.
import { CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { readConnectionStatusProbe } from '../../transport/connection/runtime-status-probe'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { connectCancel, connectRedeem, connectStart } from './bot-connector-account-operations'
import { slackCall } from './bot-slack-operations'
import { EXPIRED, TRIP_MS, type HostTrip, type HostTripStart } from './connect-host-trip'
import { GOOGLE_LINK_HOSTS, openConnectorLink } from './connector-link'
import { awaitConnectorReturn } from './connector-return-link'
import type { ConnectAsk } from './use-phone-connect-trip'

/** The trip again with its page in this phone's browser: "Open Orca" brings its link back to this
 *  phone, which hands it to the host to redeem as its own account, as the desktop does. */
async function beginConnectHere(
  client: RpcClient,
  source: 'linear' | 'github',
  switchAccount: boolean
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
  let stop = () => {}
  const returned = new Promise<string | null>((resolve) => {
    const leave = awaitConnectorReturn(source, resolve)
    const timer = setTimeout(() => stop(), TRIP_MS)
    stop = () => {
      clearTimeout(timer)
      leave()
      resolve(null)
    }
  })
  return {
    ok: true,
    trip: {
      url: started.value.authorizeUrl,
      own: false,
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
  host: HostTrip
): Promise<HostTripStart | null> {
  const capabilities = readConnectionStatusProbe(client)?.capabilities
  if (!capabilities?.includes(CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY)) {
    return null
  }
  if (ask.source === 'google') {
    // The host's flow keeps waiting on its loopback; only the page moves, and its address is pasted back.
    return openConnectorLink(host.url, GOOGLE_LINK_HOSTS) ? { ok: true, trip: host } : null
  }
  // A new trip without the host's loopback, which replaces the one started for Orca's browser.
  const started = await beginConnectHere(client, ask.source, ask.switchAccount)
  if (started.ok && !openConnectorLink(started.trip.url)) {
    started.trip.cancel()
    return null
  }
  return started
}
