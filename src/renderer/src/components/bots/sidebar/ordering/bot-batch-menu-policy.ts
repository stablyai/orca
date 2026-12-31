import { isViewOnlyBotRow } from '@/lib/shared-bot-placeholder'
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  claimItemIdentity,
  type BotWindowClaim,
  type ClaimItemIdentity,
  type WindowClaim,
  type WindowOwnershipSnapshot
} from '#shared/window-ownership/window-claims'
import { poppedBatchClaims } from '#shared/window-ownership/window-claim-batch-mutations'
import { indexWindowClaims } from '#shared/window-ownership/window-claim-conflicts'
import {
  planWindowMoveDestinations,
  resolveWindowLabel
} from '#shared/window-ownership/window-move-planner'
import type { WindowMoveDestination } from '#shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

type BotBatchReadTarget = {
  readonly workspaceId: string
  readonly hostId: ExecutionHostId
}

type BotBatchMenuPlan = {
  readonly eligibleBotClaims: readonly BotWindowClaim[]
  readonly eligibleGroupCount: number
  readonly poppedDirectClaims: readonly BotWindowClaim[]
  readonly allEligiblePopped: boolean
  /** Non-null when all eligible items are already the exact sole non-floating contents of one other window. */
  readonly soleTargetWindowKey: string | null
  /** Existing compatible non-main windows that can accept the whole eligible selection. */
  readonly moveDestinations: readonly WindowMoveDestination[]
  readonly pausableBots: readonly Bot[]
  readonly resumableBots: readonly Bot[]
  readonly unreadTargets: readonly BotBatchReadTarget[]
  readonly readToggleTargets: readonly BotBatchReadTarget[]
  readonly unmutedWorkspaceIds: readonly string[]
  readonly allWorkspaceIds: readonly string[]
  readonly deletableBots: readonly Bot[]
}

function resolveBatchMoveDestinations(args: {
  readonly claims: readonly BotWindowClaim[]
  readonly snapshot: WindowOwnershipSnapshot
  readonly describeClaim?: (claim: WindowClaim) => string | null
  readonly formatOverflow?: (count: number) => string
  readonly fallbackWindowLabel?: (windowKey: string) => string
}): readonly WindowMoveDestination[] {
  const { claims, snapshot, describeClaim, formatOverflow, fallbackWindowLabel } = args
  if (claims.length === 0) {
    return []
  }
  const claimIndex = indexWindowClaims(snapshot.claims)
  const perClaimPlans = claims.map((claim) =>
    planWindowMoveDestinations({
      item: claim,
      windows: snapshot.claims,
      claimIndex,
      ownerByWorkspace: snapshot.ownerByWorkspace,
      releaseOwnerByWorkspace: snapshot.releaseOwnerByWorkspace
    })
  )
  const candidatesByKey = new Map<string, WindowMoveDestination>()
  for (const plan of perClaimPlans) {
    for (const destination of plan.destinations) {
      if (
        destination.action === 'claim' &&
        !destination.disabled &&
        !candidatesByKey.has(destination.windowKey)
      ) {
        candidatesByKey.set(destination.windowKey, destination)
      }
    }
  }
  const shared: WindowMoveDestination[] = []
  for (const [windowKey, destination] of candidatesByKey) {
    const allCompatible = perClaimPlans.every(
      (plan) =>
        plan.currentOwnerWindowKey === windowKey ||
        plan.destinations.some(
          (candidate) =>
            candidate.action === 'claim' && candidate.windowKey === windowKey && !candidate.disabled
        )
    )
    if (allCompatible) {
      // Named here, not per claim: describing a window's bots is the expensive part.
      const entry = snapshot.claims.find((candidate) => candidate.windowKey === windowKey)
      shared.push(
        entry
          ? {
              ...destination,
              ...resolveWindowLabel(entry, describeClaim, formatOverflow, fallbackWindowLabel)
            }
          : destination
      )
    }
  }
  return shared
}

/** Resolve eligibility and counts for every action in the Bots bulk context menu. */
export function resolveBotBatchMenuPlan(args: {
  readonly entries: readonly BotSidebarSelectionEntry[]
  readonly snapshot: WindowOwnershipSnapshot
  readonly thisWindowKey: string
  readonly notificationsMutedByWorktree: Readonly<Record<string, boolean>>
  readonly isHostOffline: (hostId: ExecutionHostId) => boolean
  readonly isSharedHost: (hostId: ExecutionHostId) => boolean
  readonly describeClaim?: (claim: WindowClaim) => string | null
  readonly formatOverflow?: (count: number) => string
  readonly fallbackWindowLabel?: (windowKey: string) => string
}): BotBatchMenuPlan {
  const {
    entries,
    snapshot,
    thisWindowKey,
    notificationsMutedByWorktree,
    isHostOffline,
    isSharedHost,
    describeClaim,
    formatOverflow,
    fallbackWindowLabel
  } = args

  const eligibleBotClaims: BotWindowClaim[] = []
  let eligibleGroupCount = 0
  const seenClaims = new Set<ClaimItemIdentity>()
  const pausableBots: Bot[] = []
  const resumableBots: Bot[] = []
  const unreadTargets: BotBatchReadTarget[] = []
  const readToggleTargets: BotBatchReadTarget[] = []
  const unmutedWorkspaceIds: string[] = []
  const allWorkspaceIds: string[] = []
  const seenWorkspaceIds = new Set<string>()
  const deletableBots: Bot[] = []

  for (const entry of entries) {
    const workspaceId = folderWorkspaceKey(entry.home.id)
    if (!seenWorkspaceIds.has(workspaceId)) {
      seenWorkspaceIds.add(workspaceId)
      allWorkspaceIds.push(workspaceId)
      if (notificationsMutedByWorktree[workspaceId] !== true) {
        unmutedWorkspaceIds.push(workspaceId)
      }
    }

    const owner = entry.kind === 'group' ? entry.group : entry.bot
    const offline = isHostOffline(owner.hostId)
    // A view-only bot has a page over this window's workspace, and no workspace to move.
    if (!offline && !isViewOnlyBotRow({ folderWorkspaceId: entry.home.id })) {
      const claim: BotWindowClaim = {
        kind: 'bot',
        hostId: owner.hostId,
        homeWorkspaceKey: workspaceId,
        botId: owner.id
      }
      const itemId = claimItemIdentity(claim)
      if (!seenClaims.has(itemId)) {
        seenClaims.add(itemId)
        eligibleBotClaims.push(claim)
        if (entry.kind === 'group') {
          eligibleGroupCount += 1
        }
      }
    }

    if (entry.kind === 'group') {
      const target: BotBatchReadTarget = { workspaceId, hostId: entry.group.hostId }
      readToggleTargets.push(target)
      if (entry.home.isUnread) {
        unreadTargets.push(target)
      }
      continue
    }

    const { bot, home } = entry
    const shared = isSharedHost(bot.hostId)

    if (!offline && !shared) {
      if (bot.paused) {
        resumableBots.push(bot)
      } else {
        pausableBots.push(bot)
      }
      const target: BotBatchReadTarget = { workspaceId, hostId: bot.hostId }
      readToggleTargets.push(target)
      if (home.isUnread) {
        unreadTargets.push(target)
      }
      deletableBots.push(bot)
    }
  }

  const { poppedDirectClaims, allEligiblePopped, soleTargetWindowKey } = poppedBatchClaims(
    snapshot,
    eligibleBotClaims,
    thisWindowKey
  )
  const moveDestinations = resolveBatchMoveDestinations({
    claims: eligibleBotClaims,
    snapshot,
    describeClaim,
    formatOverflow,
    fallbackWindowLabel
  })

  return {
    eligibleBotClaims,
    eligibleGroupCount,
    poppedDirectClaims,
    allEligiblePopped,
    soleTargetWindowKey,
    moveDestinations,
    pausableBots,
    resumableBots,
    unreadTargets,
    readToggleTargets,
    unmutedWorkspaceIds,
    allWorkspaceIds,
    deletableBots
  }
}
