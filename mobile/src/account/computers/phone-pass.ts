import {
  RENEW_PHONE_PASS_METHOD,
  RenewPhonePassResultSchema
} from '../../../../src/shared/phone-pass-contract'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'

/** Reasons a newer token and pass can cure; a removed phone learns from it that it is signed out. */
export const RENEWABLE: readonly string[] = ['bad_pass', 'pass_expired', 'phone_removed']

const CHECK_MS = 60_000
const TIMEOUT_MS = 5_000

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
  let shown: string | null = null
  const send: Send = (method, params) =>
    client.sendRequest(method, params, { failWhenDisconnected: true, timeoutMs: TIMEOUT_MS })
  const timer = setInterval(async () => {
    if (client.getState() === 'connected') {
      shown = await showNewestPass(openedBy, send, shown)
    }
  }, CHECK_MS)
  return () => clearInterval(timer)
}

/** The pass the computer has now taken, or null when there is none to show or it was not taken. */
async function showNewestPass(
  openedBy: string,
  send: Send,
  shown: string | null = null
): Promise<string | null> {
  const { phoneAccount } = await import('../phone-account')
  let refusedToken: string | undefined
  for (let tries = 0; tries < 2; tries++) {
    const token = await phoneAccount.freshToken(refusedToken)
    if (token.status !== 'ok' || token.phoneKey.publicKeyB64 !== openedBy || !token.phonePass) {
      return null
    }
    const phonePass = token.phonePass.token
    if (phonePass === shown) {
      return shown
    }
    const response = await send(RENEW_PHONE_PASS_METHOD, { phonePass }).catch(() => null)
    const result = response?.ok
      ? RenewPhonePassResultSchema.safeParse(response.result).data
      : undefined
    if (result?.state === 'ok') {
      return phonePass
    }
    if (result?.state !== 'refused' || !RENEWABLE.includes(result.reason)) {
      return null
    }
    refusedToken = token.accessToken
  }
  return null
}
