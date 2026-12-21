import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  type BotWindowClaim,
  type ClaimItemIdentity,
  type WindowClaim,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import { poppedBatchClaims } from '../../../../shared/window-ownership/window-claim-batch-mutations'
import { planWindowMoveDestinations } from '../../../../shared/window-ownership/window-move-planner'
import type { WindowMoveDestination } from '../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

export type BotBatchReadTarget = {
  readonly workspaceId: string
  readonly hostId: ExecutionHostId
}

export type BotBatchMenuPlan = {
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
  const perClaimPlans = claims.map((claim) =>
    planWindowMoveDestinations({
      item: claim,
      windows: snapshot.claims,
      ownerByWorkspace: snapshot.ownerByWorkspace,
      releaseOwnerByWorkspace: snapshot.releaseOwnerByWorkspace,
      describeClaim,
      formatOverflow,
      fallbackWindowLabel
    })
  )
  const candidatesByKey = new Map<string, WindowMoveDestination>()
  for (const plan of perClaimPlans) {
    for (const destination of plan.destinations) {
      if (
        destination.action === 'claim' &&
        destination.windowKey !== MAIN_WINDOW_KEY &&
        !destination.disabled &&
        !candidatesByKey.has(destination.windowKey)
      ) {
        candidatesByKey.set(destination.windowKey, destination)
      }
    }
  }
  const shared: WindowMoveDestination[] = []
  for (const [windowKey, destination] of candidatesByKey) {
    let anyNeedsMove = false
    const allCompatible = perClaimPlans.every((plan) => {
      if (plan.currentOwnerWindowKey === windowKey) {
        return true
      }
      const match = plan.destinations.find(
        (candidate) =>
          candidate.action === 'claim' && candidate.windowKey === windowKey && !candidate.disabled
      )
      if (match) {
        anyNeedsMove = true
        return true
      }
      return false
    })
    if (allCompatible && anyNeedsMove) {
      shared.push(destination)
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

    if (entry.kind === 'group') {
      const offline = isHostOffline(entry.group.hostId)
      if (!offline) {
        const claim: BotWindowClaim = {
          kind: 'bot',
          hostId: entry.group.hostId,
          homeWorkspaceKey: workspaceId,
          botId: entry.group.id
        }
        const itemId = claimItemIdentity(claim)
        if (!seenClaims.has(itemId)) {
          seenClaims.add(itemId)
          eligibleBotClaims.push(claim)
          eligibleGroupCount += 1
        }
      }
      const target: BotBatchReadTarget = { workspaceId, hostId: entry.group.hostId }
      readToggleTargets.push(target)
      if (entry.home.isUnread) {
        unreadTargets.push(target)
      }
      continue
    }

    const { bot, home } = entry
    const offline = isHostOffline(bot.hostId)
    const shared = isSharedHost(bot.hostId)

    if (!offline) {
      const claim: BotWindowClaim = {
        kind: 'bot',
        hostId: bot.hostId,
        homeWorkspaceKey: workspaceId,
        botId: bot.id
      }
      const itemId = claimItemIdentity(claim)
      if (!seenClaims.has(itemId)) {
        seenClaims.add(itemId)
        eligibleBotClaims.push(claim)
      }
    }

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
