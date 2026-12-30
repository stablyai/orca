import {
  RELAY_HOST_CLOSE_REASON,
  type RelayHostCloseReason
} from '#shared/remote-runtime/relay/relay-host-close-reason'
import type {
  RelayAccessTokenRefresh,
  RelayIdentity
} from '../session-lifecycle/relay-session-broker-contract'

export type RelayAuthContext = {
  identity: RelayIdentity
  accessToken: string
  relayEntitled: boolean
}

export function relayIdentityKey(identity: RelayIdentity): string {
  return `${identity.userId}\0${identity.profileId}\0${identity.organizationId}`
}

// Only null proves session loss; transient reads throw and lost entitlement is not sign-out.
export function authLossCloseReason(
  context: RelayAuthContext | null
): RelayHostCloseReason | undefined {
  return context ? undefined : RELAY_HOST_CLOSE_REASON.SIGNED_OUT
}

export async function resolveRelayAccessTokenRefresh(
  readContext: (rejectedAccessToken?: string) => Promise<RelayAuthContext | null>,
  expectedIdentityKey: string,
  isStillValid: () => boolean,
  rejectedAccessToken?: string
): Promise<RelayAccessTokenRefresh> {
  if (!isStillValid()) {
    return { accessToken: null }
  }
  const context = await readContext(rejectedAccessToken)
  if (!isStillValid()) {
    return { accessToken: null }
  }
  if (!context?.relayEntitled || relayIdentityKey(context.identity) !== expectedIdentityKey) {
    return { accessToken: null, hostCloseReason: authLossCloseReason(context) }
  }
  return { accessToken: context.accessToken }
}
