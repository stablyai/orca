import { translate } from '@/i18n/i18n'
import type {
  WindowClaim,
  WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import {
  indexWindowClaims,
  type WindowClaimIndex
} from '../../../../../shared/window-ownership/window-claim-conflicts'
import {
  isUnsupportedMoveItem,
  planWindowMoveDestinations,
  type WindowMovePlanInput
} from '../../../../../shared/window-ownership/window-move-planner'
import type {
  ClaimResult,
  WindowMoveDestination,
  WindowMoveDestinationsResult
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import { formatRendererWindowClaimsOverflow } from './describe-window-claim'
import { formatWindowLabelFromSnapshot } from './window-label-format'
import { claimWindowItem, releaseWindowItemToTarget } from './window-ownership-rpc'

export type WindowMoveDestinationsOptions = {
  readonly snapshot?: WindowOwnershipSnapshot
  readonly isBotHome?: boolean
  readonly available?: boolean
  readonly allowReleaseWhenUnavailable?: boolean
  readonly describeClaim?: (claim: WindowClaim) => string | null
}

function buildMovePlanInput(
  item: WindowClaim,
  snapshot: WindowOwnershipSnapshot,
  hydrated: boolean,
  options?: WindowMoveDestinationsOptions
): (WindowMovePlanInput & { readonly claimIndex: WindowClaimIndex }) | null {
  const hasDesktopWindowRpc =
    typeof window !== 'undefined' && typeof window.api?.runtime?.call === 'function'
  if (!hasDesktopWindowRpc || !hydrated) {
    return null
  }
  return {
    item,
    windows: snapshot.claims,
    claimIndex: indexWindowClaims(snapshot.claims),
    ownerByWorkspace: snapshot.ownerByWorkspace,
    releaseOwnerByWorkspace: snapshot.releaseOwnerByWorkspace,
    availability: {
      available: options?.available ?? true,
      ...(options?.allowReleaseWhenUnavailable ? { allowReleaseWhenUnavailable: true } : {}),
      ...(options?.isBotHome ? { isBotHome: true } : {})
    },
    mainWindowLabel: translate('sidebar.windowMenu.mainWindow', 'Main Window'),
    describeClaim: options?.describeClaim,
    formatOverflow: (count) => formatRendererWindowClaimsOverflow(count),
    fallbackWindowLabel: (windowKey) => formatWindowLabelFromSnapshot(windowKey, snapshot)
  }
}

export function resolveWindowMoveDestinations(
  item: WindowClaim,
  snapshot: WindowOwnershipSnapshot,
  hydrated: boolean,
  options?: WindowMoveDestinationsOptions
): WindowMoveDestinationsResult | null {
  const effectiveSnapshot = options?.snapshot ?? snapshot
  const input = buildMovePlanInput(item, effectiveSnapshot, hydrated, options)
  if (!input || isUnsupportedMoveItem(item, input.claimIndex, options?.isBotHome)) {
    return null
  }
  return planWindowMoveDestinations(input)
}

export async function executeWindowMoveDestination(
  item: WindowClaim,
  destination: WindowMoveDestination,
  sourceWindowKey?: string
): Promise<ClaimResult> {
  if (destination.action === 'release') {
    return await releaseWindowItemToTarget(destination.releaseWindowKey, item, {
      targetWindowKey: destination.windowKey,
      sourceWindowKey: destination.releaseWindowKey
    })
  }
  return await claimWindowItem(
    item,
    { windowKey: destination.windowKey },
    sourceWindowKey !== undefined ? { sourceWindowKey } : undefined
  )
}
