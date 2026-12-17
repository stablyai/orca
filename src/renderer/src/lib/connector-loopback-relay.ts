// Shared desktop loopback relay for paired-host connector sign-ins (Linear, GitHub, Slack, Discord).
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  createKeyedOwnedLoopbacks,
  createManagedLoopback
} from '@/runtime/mcp-servers/remote-oauth-loopback'
import type { BotSlackResult } from '../../../shared/connector-bot-slack-contract'
import {
  CONNECTOR_CONNECT_CODE_PATTERN,
  CONNECTOR_CONNECT_LOOPBACK_PATH,
  type ConnectorConnectSource
} from '../../../shared/connectors/connector-return-link-url'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { OauthLoopbackOutcome } from '../../../shared/oauth-loopback-ipc'
import type { ConnectorConnectRedeem } from '../../../../cloud/packages/connector-contract/src/connect-messages'
import { CONNECTOR_TRIP_EXPIRED as EXPIRED, connectorTripCalls } from './bot-connector-host-calls'
import { failWaitingConnectorTrip, tripOf } from './connector-connect-store'
import {
  isPairedReturnCurrent,
  resolvePairedConnectorReturn,
  type PairedConnectorReturn
} from './connector-return-host'
import { signedInOrcaAccount } from './signed-in-orca-account'

export type ConnectorLoopbackHandle = {
  readonly port: number
  readonly nonce: string
  watch: (onResult: (code: string) => Promise<OauthLoopbackOutcome>, onEnded: () => void) => void
  cancel: () => void
}

const active = createKeyedOwnedLoopbacks()
const keyOf = (hostId: ExecutionHostId, source: ConnectorConnectSource) => `${hostId}\0${source}`
const randomNonce = (): string =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')

export async function openConnectorLoopback(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  timeoutMs: number,
  isCurrent: () => boolean
): Promise<ConnectorLoopbackHandle | null> {
  const api = isPairedWebClientWindow() ? undefined : window.api?.oauthLoopback
  if (!api) {
    return null
  }
  const nonce = randomNonce()
  const opened = await api
    .open({
      host: '127.0.0.1',
      port: 0,
      path: CONNECTOR_CONNECT_LOOPBACK_PATH,
      mode: 'connector',
      expectedState: nonce,
      requireState: true,
      timeoutMs
    })
    .catch(() => null)
  if (!opened || !isCurrent()) {
    if (opened) {
      void api.cancel({ listenerId: opened.listenerId }).catch(() => {})
    }
    return null
  }
  const managed = createManagedLoopback(api, opened.listenerId)
  const key = keyOf(hostId, source)
  active.set(key, managed)
  return {
    port: opened.port,
    nonce,
    watch: (onResult, onEnded) =>
      managed.watch(
        opened.listenerId,
        async ({ query }) => {
          const code = new URLSearchParams(query).get('r')
          return !managed.isCancelled() &&
            code !== null &&
            CONNECTOR_CONNECT_CODE_PATTERN.test(code)
            ? onResult(code)
            : { ok: false }
        },
        onEnded
      ),
    cancel: () => active.cancelHandle(key, managed)
  }
}

export async function redeemPairedConnectorLoopback(
  source: ConnectorConnectSource,
  request: number,
  pairedReturn: PairedConnectorReturn,
  tripId: string,
  desktopAccount: string | null,
  result: string,
  settle: (
    hostId: ExecutionHostId,
    source: ConnectorConnectSource,
    request: number,
    redeemed: BotSlackResult<ConnectorConnectRedeem>
  ) => Promise<void>
): Promise<OauthLoopbackOutcome> {
  const trip = tripOf(pairedReturn.hostId, source)
  if (request !== trip.latest) {
    return { ok: false }
  }
  if (signedInOrcaAccount() !== desktopAccount || !(await isPairedReturnCurrent(pairedReturn))) {
    failWaitingConnectorTrip(trip, request, EXPIRED)
    return { ok: false }
  }
  if (request !== trip.latest) {
    return { ok: false }
  }
  const redeemRequest = ++trip.latest
  const redeemed = await connectorTripCalls(
    pairedReturn.hostId,
    source,
    pairedReturn.pairingRevision
  ).redeem(result, tripId)
  await settle(pairedReturn.hostId, source, redeemRequest, redeemed)
  return { ok: redeemed.ok }
}

export async function preparePairedConnectorLoopback(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  hasBot: boolean,
  timeoutMs: number,
  failedError: string,
  isCurrent: () => boolean
): Promise<
  | {
      ok: true
      pairedReturn: PairedConnectorReturn | undefined
      loopback: ConnectorLoopbackHandle | null
      desktopAccount: string | null
    }
  | { ok: false; error: string }
> {
  const desktopAccount = signedInOrcaAccount()
  const resolved = await resolvePairedConnectorReturn(hostId, hasBot, failedError)
  if (!resolved.ok || !isCurrent()) {
    return resolved.ok
      ? { ok: true, pairedReturn: undefined, loopback: null, desktopAccount }
      : resolved
  }
  const pairedReturn = resolved.value
  const loopback = pairedReturn
    ? await openConnectorLoopback(hostId, source, timeoutMs, isCurrent)
    : null
  return { ok: true, pairedReturn, loopback, desktopAccount }
}

export function watchPairedConnectorLoopback(
  prepared: {
    pairedReturn: PairedConnectorReturn | undefined
    loopback: ConnectorLoopbackHandle | null
    desktopAccount: string | null
  },
  accepted: boolean,
  args: {
    source: ConnectorConnectSource
    request: number
    tripId: string
    clearExpiry: () => void
    settle: (
      hostId: ExecutionHostId,
      source: ConnectorConnectSource,
      request: number,
      redeemed: BotSlackResult<ConnectorConnectRedeem>
    ) => Promise<void>
  }
): ConnectorLoopbackHandle | null {
  const { loopback, pairedReturn, desktopAccount } = prepared
  if (!loopback) {
    return null
  }
  if (!accepted || !pairedReturn) {
    loopback.cancel()
    return null
  }
  const trip = tripOf(pairedReturn.hostId, args.source)
  loopback.watch(
    (code) => {
      args.clearExpiry()
      return redeemPairedConnectorLoopback(
        args.source,
        args.request,
        pairedReturn,
        args.tripId,
        desktopAccount,
        code,
        args.settle
      )
    },
    () => {
      args.clearExpiry()
      failWaitingConnectorTrip(trip, args.request, EXPIRED)
    }
  )
  return loopback
}

export const cancelConnectorLoopback = (
  hostId: ExecutionHostId,
  source: ConnectorConnectSource
): void => active.cancel(keyOf(hostId, source))
