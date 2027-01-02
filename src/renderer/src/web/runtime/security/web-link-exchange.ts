import { createExchangeDeviceToken } from '#shared/remote-runtime/pairing/exchange-device-token'
import {
  EXCHANGE_PAIRING_TICKET_METHOD,
  PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY
} from '#shared/remote-runtime/pairing/ticket-exchange-capability'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { WebLinkExchange } from '../../pairing/web-runtime-environment'
import {
  tokenOnlyCredentialSource,
  type WebRuntimeCredentialSource
} from './web-runtime-credential-source'
import { readCapabilities } from './web-runtime-device-key-migration'

/**
 * For plain-http pages, which can never hold a device key: trades the link's token for one made
 * here, so the link stops working once this browser has used it. Storage is read on every dial
 * because another tab may have finished the trade.
 */
export function linkExchangeCredentialSource(args: {
  linkToken: string
  /** Throws while storage cannot be read. */
  read: () => WebLinkExchange | null
  /** Writes nothing once this link is no longer the saved pairing; throws when it cannot record. */
  save: (exchange: WebLinkExchange) => void
}): WebRuntimeCredentialSource {
  const link = { kind: 'legacy-token', deviceToken: args.linkToken } as const
  let unavailable = false
  // Why also in memory: another tab can clear this pairing or pair another link. That removes the
  // records and stops `save` from writing new ones, but must not end this page's access.
  let proposal: string | null = null
  let own: string | null = null
  let unreadable = false
  // Why catch here: a dial must still open a socket, with the token in memory or the link.
  const readOwn = (): string | null => {
    try {
      const stored = args.read()
      own = stored?.accepted ? stored.deviceToken : own
      unreadable = false
    } catch {
      unreadable = true
    }
    return own
  }
  return {
    ...tokenOnlyCredentialSource(args.linkToken, { tryV2Token: true }),
    nextPlan: (allowMigration) => {
      const accepted = readOwn()
      if (accepted) {
        return { kind: 'legacy-token', deviceToken: accepted }
      }
      if (!allowMigration || unavailable) {
        return link
      }
      try {
        const stored = args.read()?.deviceToken
        // Why ours first: the host may hold it already and refuses any other token for this link.
        const replacement = proposal ?? stored ?? createExchangeDeviceToken()
        if (!stored && !proposal) {
          // Why before asking: a reply lost to a reload is asked for again with the same token.
          args.save({ deviceToken: replacement })
        }
        proposal = replacement
        return { ...link, replacement }
      } catch {
        return link
      }
    },
    migrationUnavailable: () => {
      unavailable = true
    },
    linkExchanged: (replacement) => {
      try {
        args.save({ deviceToken: replacement, accepted: true })
      } catch {
        // Why read back: a save can fail after the token is stored, and then the link must not stay
        // valid. A token that is not stored must not be signed in with; a reload would lose access.
        return readOwn() === replacement
      }
      own = replacement
      return true
    },
    replacedElsewhere: (deviceToken) => {
      const accepted = readOwn()
      // Why retry while unreadable: another tab may have traded the link; the redial reads again.
      return accepted !== null ? accepted !== deviceToken : unreadable
    }
  }
}

/**
 * True once the host will take `replacement`. It keeps taking the link until this browser signs in
 * with `replacement`, so every failure keeps the link, and the caller may store the token later.
 */
export async function exchangeWebPairingLink(args: {
  replacement: string
  source: WebRuntimeCredentialSource
  call: (method: string, params?: unknown) => Promise<RuntimeRpcResponse<unknown>>
}): Promise<boolean> {
  const { replacement, source } = args
  try {
    const status = await args.call('status.get')
    if (
      status.ok &&
      readCapabilities(status.result).includes(PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY)
    ) {
      const reply = await args.call(EXCHANGE_PAIRING_TICKET_METHOD, { deviceToken: replacement })
      if (reply.ok) {
        return true
      }
    }
    source.migrationUnavailable()
  } catch (error) {
    // Why not unavailable: the reply may only be lost, so the next dial asks again.
    console.warn('[web] Could not replace the pairing link yet; it keeps working.', error)
  }
  return false
}
