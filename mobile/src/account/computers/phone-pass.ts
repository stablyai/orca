import { withTimeout } from '../../../../src/shared/concurrency/promise-timeout-fallback'
import {
  RENEW_PHONE_PASS_METHOD,
  RenewPhonePassResultSchema
} from '../../../../src/shared/phone-pass-contract'
import { subscribeConnectionRevival } from '../../diagnostics/connection/connection-revival-signal'
import type { HostProfile } from '../../host-catalog/host-profile'
import { isHostCatalogObserver } from '../../host-catalog/host-action'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'

/** Reasons a newer token and pass can cure; a removed phone learns from it that it is signed out. */
export const RENEWABLE: readonly string[] = ['bad_pass', 'pass_expired', 'phone_removed']

const CHECK_MS = 60_000
const TIMEOUT_MS = 5_000
// Well under what a connection may take: 4 s to a computer nearby, 12 s through the relay.
const RENEWAL_WAIT_MS = 3_000

type Send = (method: string, params: unknown) => Promise<RpcResponse>
/** Settles once the pass was tried. Never rejects: whether the phone gets in is the computer's answer. */
export type ShowPass = (send: Send) => Promise<unknown>

/** What a computer opened by sign-in is shown before any other call; none for one paired by code. */
export function showPassOf({ openedBy }: HostProfile): ShowPass | undefined {
  return openedBy ? (send) => showNewestPass(openedBy, send) : undefined
}

/** Shows a connected computer each newer pass, before the one it has runs out. Returns its stop. */
export function keepPassShown({ openedBy }: HostProfile, client: RpcClient): () => void {
  if (!openedBy) {
    return () => {}
  }
  let answered: string | null = null
  let checking = false
  const send: Send = (method, params) =>
    client.sendRequest(method, params, { failWhenDisconnected: true, timeoutMs: TIMEOUT_MS })
  const check = async () => {
    if (!checking && client.getState() === 'connected') {
      checking = true
      answered = await showNewestPass(openedBy, send, answered)
      checking = false
    }
  }
  const timer = setInterval(check, CHECK_MS)
  // Timers stand still while the app is in the background.
  const stopRevival = subscribeConnectionRevival(() => void check())
  return () => {
    clearInterval(timer)
    stopRevival()
  }
}

/** The pass the computer has now taken or refused, so it is not sent again; null while it has said neither. */
async function showNewestPass(
  openedBy: string,
  send: Send,
  answered: string | null = null
): Promise<string | null> {
  const account = await import('../phone-account')
  // Only the front process can spend the phone's single-use refresh token.
  const observer = isHostCatalogObserver()
  const saved = observer ? await withTimeout(account.storedSignIn(), RENEWAL_WAIT_MS, null) : null
  // One limit for all tries.
  const waitUntil = performance.now() + RENEWAL_WAIT_MS
  let refusedToken: string | undefined
  for (;;) {
    // Late or without an answer, the pass at hand may still count. The renewal itself goes on.
    if (!observer) {
      const renewal = account.phoneAccount.freshToken(refusedToken)
      await withTimeout<unknown>(renewal, Math.max(0, waitUntil - performance.now()), null)
    }
    const held = observer ? null : account.phoneAccount.heldSession()
    const phonePass = saved?.pass ?? held?.phonePass?.token
    if (!phonePass || (saved?.publicKeyB64 ?? held?.phoneKey.publicKeyB64) !== openedBy) {
      return null
    }
    if (phonePass === answered) {
      return answered
    }
    const response = await send(RENEW_PHONE_PASS_METHOD, { phonePass }).catch(() => null)
    const result = response?.ok
      ? RenewPhonePassResultSchema.safeParse(response.result).data
      : undefined
    if (!result || (result.state === 'refused' && result.reason === 'try_again')) {
      return null
    }
    answered = phonePass
    if (!held || result.state === 'ok' || refusedToken || !RENEWABLE.includes(result.reason)) {
      return answered
    }
    refusedToken = held.accessToken
  }
}
