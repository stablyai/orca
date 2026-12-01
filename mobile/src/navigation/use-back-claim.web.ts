import { useContext, useEffect, useRef } from 'react'
import { usePageBridgeClientIfPresent } from '../transport/connection/client-context.web'
import type { PageBackHold } from '../mobile-web-shell/bridge/page-lifecycle/page-back-consumers'
import { BackClaimScopeContext } from './back-claim-scope'
import { useRouteShown } from './route-shown'
import type { BackClaim } from './use-back-claim'

// Claim shell Back on empty/nonempty stack edges; RN Web cannot intercept it. Older shells keep native pop behavior.
export function useBackClaim(claim: BackClaim, placement: PageBackHold['placement'] = 'top'): void {
  const scope = useContext(BackClaimScopeContext)
  // A screen hidden under a pushed HostStack route must not hold or register Back claims over the visible route.
  const shown = useRouteShown()
  // Hold handler/client refs to avoid churn; one client lives for the document, and null outside its provider means nothing to claim.
  const client = usePageBridgeClientIfPresent()
  const latest = useRef({ claim, client })
  // Refresh refs after commit before registration so discarded renders cannot change active behavior.
  useEffect(() => {
    latest.current = { claim, client }
  })
  const claimed = claim !== null && client !== null && shown

  useEffect(() => {
    if (!claimed) {
      return
    }
    return latest.current.client?.claimBack(() => latest.current.claim?.() ?? false, {
      scope,
      placement
    })
  }, [claimed, scope, placement])
}
