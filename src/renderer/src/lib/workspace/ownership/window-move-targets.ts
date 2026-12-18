import { translate } from '@/i18n/i18n'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { admitsClaim } from '../../../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowClaims,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import type {
  ClaimResult,
  ClaimTarget,
  WindowDropPoint
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import { formatWindowLabelFromSnapshot } from './window-label-format'
import { claimWindowItem, releaseWindowItemToMain } from './window-ownership-rpc'

export type ExistingWindowMoveTarget = {
  readonly windowKey: string
  readonly label: string
  readonly disabled: boolean
}

function describeBotWindow(entry: WindowClaims): string | null {
  const bots = entry.claims.filter((claim) => claim.kind === 'bot')
  const first = bots[0]
  if (!first || first.kind !== 'bot') {
    return null
  }
  const name = readHostBots(first.hostId)
    .find((bot) => bot.id === first.botId)
    ?.name?.trim()
  if (!name) {
    return null
  }
  return bots.length > 1 ? `${name} +${bots.length - 1}` : name
}

/**
 * Open windows `item` can move into: Main (when it lives elsewhere) and every other window whose
 * claims admit it, by the same rule main validates with, so the list never offers a refused move.
 * Main is offered only where releasing `item`'s own claim really lands it in Main: a bot nested under
 * another claimed bot home falls to that enclosing window instead (main's resolver computes it).
 * While `offline`, only Main stays enabled: returning there is a local release, not a host update.
 */
export function resolveExistingWindowMoveTargets(
  item: WindowClaim,
  ownerWindowKey: string,
  snapshot: WindowOwnershipSnapshot,
  offline = false
): ExistingWindowMoveTarget[] {
  const targets: ExistingWindowMoveTarget[] = []
  const itemId = claimItemIdentity(item)
  const ownsOwnClaim = snapshot.claims.some(
    (entry) =>
      entry.windowKey === ownerWindowKey &&
      entry.claims.some((claim) => claimItemIdentity(claim) === itemId)
  )
  const fallsToEnclosingWindow =
    item.kind === 'bot' &&
    snapshot.botReleaseOwnerByHome?.[workspaceIdentityOf(item.hostId, item.homeWorkspaceKey)] !==
      undefined
  if (ownerWindowKey !== MAIN_WINDOW_KEY && ownsOwnClaim && !fallsToEnclosingWindow) {
    targets.push({
      windowKey: MAIN_WINDOW_KEY,
      label: translate('sidebar.windowMenu.mainWindow', 'Main Window'),
      disabled: false
    })
  }
  for (const entry of snapshot.claims) {
    if (
      entry.windowKey === MAIN_WINDOW_KEY ||
      entry.windowKey === ownerWindowKey ||
      entry.claims.length === 0 ||
      !admitsClaim(entry.claims, item)
    ) {
      continue
    }
    targets.push({
      windowKey: entry.windowKey,
      label:
        (item.kind === 'bot' ? describeBotWindow(entry) : null) ??
        formatWindowLabelFromSnapshot(entry.windowKey, snapshot),
      disabled: offline
    })
  }
  return targets
}

/** True when dropping `item` on `targetWindowKey` is a move the window menu would also offer. */
export function isExistingWindowMoveTarget(
  item: WindowClaim,
  ownerWindowKey: string,
  snapshot: WindowOwnershipSnapshot,
  targetWindowKey: string
): boolean {
  return resolveExistingWindowMoveTargets(item, ownerWindowKey, snapshot).some(
    ({ windowKey }) => windowKey === targetWindowKey
  )
}

/** False when the item is already the only claim of its window, where a new window would change nothing. */
export function canMoveToNewWindow(
  ownerWindowKey: string,
  snapshot: WindowOwnershipSnapshot
): boolean {
  if (ownerWindowKey === MAIN_WINDOW_KEY) {
    return true
  }
  const owner = snapshot.claims.find((entry) => entry.windowKey === ownerWindowKey)
  return (owner?.claims.length ?? 0) > 1
}

/** Move `item` from `ownerWindowKey` into Main, another open window, or a new window. */
export async function moveWindowItem(
  item: WindowClaim,
  ownerWindowKey: string,
  target: ClaimTarget,
  options?: { readonly dropPoint?: WindowDropPoint }
): Promise<ClaimResult | boolean> {
  if (target === 'new-window') {
    return await claimWindowItem(item, 'new-window', options)
  }
  if (target.windowKey === ownerWindowKey) {
    return true
  }
  if (target.windowKey === MAIN_WINDOW_KEY) {
    return await releaseWindowItemToMain(ownerWindowKey, item)
  }
  return await claimWindowItem(item, target, options)
}
