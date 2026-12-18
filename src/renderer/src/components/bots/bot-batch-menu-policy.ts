import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  claimItemIdentity,
  type BotWindowClaim,
  type ClaimItemIdentity,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import { poppedBatchClaims } from '../../../../shared/window-ownership/window-claim-batch-mutations'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

export type BotBatchReadTarget = {
  readonly workspaceId: string
  readonly hostId: ExecutionHostId
}

export type BotBatchMenuPlan = {
  readonly eligibleBotClaims: readonly BotWindowClaim[]
  readonly poppedDirectClaims: readonly BotWindowClaim[]
  readonly allEligiblePopped: boolean
  /** Non-null when all eligible bots are already the exact sole non-floating contents of one other window. */
  readonly soleTargetWindowKey: string | null
  readonly pausableBots: readonly Bot[]
  readonly resumableBots: readonly Bot[]
  readonly unreadTargets: readonly BotBatchReadTarget[]
  readonly readToggleTargets: readonly BotBatchReadTarget[]
  readonly unmutedWorkspaceIds: readonly string[]
  readonly allWorkspaceIds: readonly string[]
  readonly deletableBots: readonly Bot[]
}

/** Resolve eligibility and counts for every action in the Bots bulk context menu. */
export function resolveBotBatchMenuPlan(args: {
  readonly entries: readonly BotSidebarSelectionEntry[]
  readonly snapshot: WindowOwnershipSnapshot
  readonly thisWindowKey: string
  readonly notificationsMutedByWorktree: Readonly<Record<string, boolean>>
  readonly isHostOffline: (hostId: ExecutionHostId) => boolean
  readonly isSharedHost: (hostId: ExecutionHostId) => boolean
}): BotBatchMenuPlan {
  const {
    entries,
    snapshot,
    thisWindowKey,
    notificationsMutedByWorktree,
    isHostOffline,
    isSharedHost
  } = args

  const eligibleBotClaims: BotWindowClaim[] = []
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

    const item = entry.kind === 'group' ? entry.group : entry.bot
    const offline = isHostOffline(item.hostId)
    if (!offline) {
      const claim: BotWindowClaim = {
        kind: 'bot',
        hostId: item.hostId,
        homeWorkspaceKey: workspaceId,
        botId: item.id
      }
      const itemId = claimItemIdentity(claim)
      if (!seenClaims.has(itemId)) {
        seenClaims.add(itemId)
        eligibleBotClaims.push(claim)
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

  return {
    eligibleBotClaims,
    poppedDirectClaims,
    allEligiblePopped,
    soleTargetWindowKey,
    pausableBots,
    resumableBots,
    unreadTargets,
    readToggleTargets,
    unmutedWorkspaceIds,
    allWorkspaceIds,
    deletableBots
  }
}
