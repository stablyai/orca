import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isNonFloatingWindowClaim,
  type BotWindowClaim,
  type ClaimItemIdentity,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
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

    if (entry.kind === 'group') {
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

  const directOwnerByItemId = new Map<ClaimItemIdentity, string>()
  const nonFloatingClaimIdsByWindow = new Map<string, Set<ClaimItemIdentity>>()
  for (const entry of snapshot.claims) {
    if (!entry.windowKey || entry.windowKey === MAIN_WINDOW_KEY) {
      continue
    }
    const ids = new Set<ClaimItemIdentity>()
    for (const claim of entry.claims) {
      if (!isNonFloatingWindowClaim(claim)) {
        continue
      }
      const id = claimItemIdentity(claim)
      ids.add(id)
      if (!directOwnerByItemId.has(id)) {
        directOwnerByItemId.set(id, entry.windowKey)
      }
    }
    nonFloatingClaimIdsByWindow.set(entry.windowKey, ids)
  }

  const poppedDirectClaims: BotWindowClaim[] = []
  const directOwnerWindows = new Set<string>()
  for (const claim of eligibleBotClaims) {
    const owner = directOwnerByItemId.get(claimItemIdentity(claim))
    if (owner && owner !== MAIN_WINDOW_KEY) {
      poppedDirectClaims.push(claim)
      directOwnerWindows.add(owner)
    }
  }

  const allEligiblePopped =
    eligibleBotClaims.length > 0 && poppedDirectClaims.length === eligibleBotClaims.length
  let soleTargetWindowKey: string | null = null
  if (allEligiblePopped && directOwnerWindows.size === 1) {
    const onlyOwner = directOwnerWindows.values().next().value
    if (onlyOwner && onlyOwner !== thisWindowKey) {
      const windowIds = nonFloatingClaimIdsByWindow.get(onlyOwner)
      if (windowIds && windowIds.size === eligibleBotClaims.length) {
        soleTargetWindowKey = onlyOwner
      }
    }
  }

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
