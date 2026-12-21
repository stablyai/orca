import { translate } from '@/i18n/i18n'
import { projectGroupIdFromRepoId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { hasBotClaimOnWorkspace } from '../../../../../shared/window-ownership/window-claim-mutations'
import {
  isFloatingTerminalWindowClaim,
  type WindowClaim,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import {
  planWindowMoveAction,
  planWindowMoveDestinations,
  type WindowMovePlanInput
} from '../../../../../shared/window-ownership/window-move-planner'
import type {
  ClaimResult,
  WindowMoveAction,
  WindowMoveDestination,
  WindowMoveDestinationsResult
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import {
  describeRendererWindowClaim,
  formatRendererWindowClaimsOverflow
} from './describe-window-claim'
import { formatWindowLabelFromSnapshot } from './window-label-format'
import { claimWindowItem, releaseWindowItemToTarget } from './window-ownership-rpc'

export type WindowMoveDestinationsOptions = {
  readonly snapshot?: WindowOwnershipSnapshot
  readonly isBotHome?: boolean
  readonly available?: boolean
  readonly allowReleaseWhenUnavailable?: boolean
  readonly describeClaim?: (claim: WindowClaim) => string | null
  readonly formatOverflow?: (count: number) => string
}

function isEligibleMenuItem(
  item: WindowClaim,
  snapshot: WindowOwnershipSnapshot,
  isBotHome?: boolean
): boolean {
  if (item.kind === 'group') {
    return false
  }
  if (item.kind === 'project') {
    return projectGroupIdFromRepoId(item.repoId) === null
  }
  if (item.kind === 'workspace') {
    if (isFloatingTerminalWindowClaim(item) || isBotHome) {
      return false
    }
    return !hasBotClaimOnWorkspace(snapshot.claims, item.hostId, item.workspaceKey)
  }
  return true
}

function buildMovePlanInput(
  item: WindowClaim,
  snapshot: WindowOwnershipSnapshot,
  hydrated: boolean,
  options?: WindowMoveDestinationsOptions
): WindowMovePlanInput | null {
  const hasDesktopWindowRpc =
    typeof window !== 'undefined' && typeof window.api?.runtime?.call === 'function'
  if (!hasDesktopWindowRpc || !hydrated) {
    return null
  }
  return {
    item,
    windows: snapshot.claims,
    ownerByWorkspace: snapshot.ownerByWorkspace,
    releaseOwnerByWorkspace: snapshot.releaseOwnerByWorkspace,
    availability: {
      available: options?.available ?? true,
      ...(options?.allowReleaseWhenUnavailable ? { allowReleaseWhenUnavailable: true } : {}),
      ...(options?.isBotHome ? { isBotHome: true } : {})
    },
    mainWindowLabel: translate('sidebar.windowMenu.mainWindow', 'Main Window'),
    describeClaim: options?.describeClaim ?? ((claim) => describeRendererWindowClaim(claim)),
    formatOverflow:
      options?.formatOverflow ?? ((count) => formatRendererWindowClaimsOverflow(count)),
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
  if (!input || !isEligibleMenuItem(item, effectiveSnapshot, options?.isBotHome)) {
    return null
  }
  return planWindowMoveDestinations(input)
}

export function resolveWindowMoveAction(
  item: WindowClaim,
  target: string | null,
  snapshot: WindowOwnershipSnapshot,
  hydrated: boolean,
  options?: WindowMoveDestinationsOptions & { readonly sourceWindowKey?: string }
): WindowMoveAction {
  const effectiveSnapshot = options?.snapshot ?? snapshot
  const input = buildMovePlanInput(item, effectiveSnapshot, hydrated, options)
  if (!input) {
    return { action: 'refuse', reason: 'unavailable' }
  }
  return planWindowMoveAction(
    input,
    target,
    options?.sourceWindowKey !== undefined
      ? { sourceWindowKey: options.sourceWindowKey }
      : undefined
  )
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
