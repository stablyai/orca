import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { NextHostAccountResolution } from './next-account-resolution'

export type SkippedAccountCandidate = {
  id: string
  reason:
    | 'paused'
    | 'notSignedIn'
    | 'coolingDown'
    | 'couldNotCheck'
    | 'historyBlocked'
    | 'otherRuntime'
    | 'sameAccount'
}

/** The last no-account result logged per provider, so a repeated pass logs it once. */
const logged = new Map<OrderedAccountProvider, string>()

/** Logs why each later account was passed over when none can take over: the reason shown to the
 *  person names only one of them. */
export function logNoAccountOnce(
  provider: OrderedAccountProvider,
  next: NextHostAccountResolution
): NextHostAccountResolution {
  if (!('reason' in next)) {
    logged.delete(provider)
    return next
  }
  const skips = JSON.stringify([next.reason, next.skipped ?? []])
  if (logged.get(provider) !== skips) {
    logged.set(provider, skips)
    console.warn(`[accounts] No ${provider} account to switch to:`, skips)
  }
  return next
}
