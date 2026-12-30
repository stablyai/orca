import { usePageBackClaim } from '../transport/connection/client-context.web'
import type { PageBackHold } from '../mobile-web-shell/bridge/page-lifecycle/page-back-consumers'
import type { BackClaim } from './use-back-claim'

// Claim shell Back on empty/nonempty stack edges; RN Web cannot intercept it. Older shells keep native pop behavior.
export function useBackClaim(claim: BackClaim, placement: PageBackHold['placement'] = 'top'): void {
  usePageBackClaim(claim, placement)
}
