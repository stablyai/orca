import { useEffect, useMemo } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { useBotHostDown } from '@/lib/bot-host-views'
import { useCurrentWindowBotClaims } from '@/lib/workspace/ownership/window-ownership-client'
import {
  setVisibleWorktreeShortcutTargets,
  type VisibleWorktreeShortcutTarget
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  workspaceIdentityOf,
  type BotWindowClaim
} from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { buildBotWindowShortcutTargets } from './bot-window-shortcut-targets'
import type { BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'

export type UnresolvedBotWindowClaim = {
  readonly claim: BotWindowClaim
  readonly bot: Bot | null
}

/** Scope all listed bots and bot groups down to only those claimed by a popped-out bot window. */
export function scopeBotWindowItems(
  claims: readonly BotWindowClaim[],
  allBots: readonly Bot[],
  allGroups: readonly BotGroup[]
): {
  readonly bots: Bot[]
  readonly groups: BotGroup[]
} {
  if (claims.length === 0) {
    return { bots: [], groups: [] }
  }
  const claimedHomes = new Set(
    claims.map((claim) => workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey))
  )
  const claimedIds = new Set(claims.map((claim) => `${claim.hostId}|${claim.botId}`))
  const matches = (item: { hostId: Bot['hostId']; id: string; folderWorkspaceId: string }) =>
    claimedHomes.has(
      workspaceIdentityOf(item.hostId, folderWorkspaceKey(item.folderWorkspaceId))
    ) || claimedIds.has(`${item.hostId}|${item.id}`)
  return {
    bots: allBots.filter(matches),
    groups: allGroups.filter(matches)
  }
}

/** Claims in this bot window whose resolved entry is not yet present (for example an offline host). */
export function collectUnresolvedBotWindowClaims(
  claims: readonly BotWindowClaim[],
  scopedBots: readonly Bot[],
  savedEntries: readonly BotSidebarEntry<Bot, BotGroup, FolderWorkspace>[]
): UnresolvedBotWindowClaim[] {
  if (claims.length === 0) {
    return []
  }
  const resolvedHomes = new Set(
    savedEntries.map((entry) =>
      workspaceIdentityOf(
        entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId,
        folderWorkspaceKey(entry.home.id)
      )
    )
  )
  const unresolved: UnresolvedBotWindowClaim[] = []
  for (const claim of claims) {
    const homeId = workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)
    if (resolvedHomes.has(homeId)) {
      continue
    }
    const bot =
      scopedBots.find(
        (candidate) =>
          candidate.hostId === claim.hostId &&
          (candidate.id === claim.botId ||
            folderWorkspaceKey(candidate.folderWorkspaceId) === claim.homeWorkspaceKey)
      ) ?? null
    unresolved.push({ claim, bot })
  }
  return unresolved
}

/** True when a bot window has a claim that does not match any known bot (so it may be a bot group). */
export function hasUnmatchedBotClaim(
  claims: readonly BotWindowClaim[],
  allBots: readonly Bot[]
): boolean {
  if (claims.length === 0) {
    return false
  }
  const botHomes = new Set(
    allBots.map((bot) => workspaceIdentityOf(bot.hostId, folderWorkspaceKey(bot.folderWorkspaceId)))
  )
  const botIds = new Set(allBots.map((bot) => `${bot.hostId}|${bot.id}`))
  return claims.some(
    (claim) =>
      !botHomes.has(workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)) &&
      !botIds.has(`${claim.hostId}|${claim.botId}`)
  )
}

/** Resolve scoped bots, groups, and host-down state for a popped-out bot or bot-tab window (pass-through in main). */
export function useBotWindowScopedLists(
  windowScoped: boolean,
  scopedClaimsOverride?: readonly BotWindowClaim[]
) {
  const currentBotClaims = useCurrentWindowBotClaims()
  const windowClaims = scopedClaimsOverride ?? currentBotClaims
  const allBots = useBots()
  const needGroups = useMemo(
    () => !windowScoped || hasUnmatchedBotClaim(windowClaims, allBots),
    [windowScoped, windowClaims, allBots]
  )
  const allGroups = useBotGroups(needGroups)
  const scoped = useMemo(
    () => (windowScoped ? scopeBotWindowItems(windowClaims, allBots, allGroups) : null),
    [windowScoped, windowClaims, allBots, allGroups]
  )
  const bots = scoped ? scoped.bots : allBots
  const groups = scoped ? scoped.groups : allGroups
  const primaryClaim = windowScoped ? (windowClaims[0] ?? null) : null
  const primaryBotId = windowScoped ? (bots[0]?.id ?? primaryClaim?.botId) : undefined
  const primaryHostId = windowScoped
    ? (bots[0]?.hostId ?? primaryClaim?.hostId ?? LOCAL_EXECUTION_HOST_ID)
    : LOCAL_EXECUTION_HOST_ID
  const singleClaimHostDown = useBotHostDown(primaryHostId)
  const offlineStripDown = windowScoped && windowClaims.length === 1 ? singleClaimHostDown : null
  return { windowClaims, allBots, bots, groups, primaryBotId, primaryHostId, offlineStripDown }
}

/** Keep Cmd+1..9 and prev/next workspace cycling scoped to a popped-out bot window's visible entries. */
export function useBotWindowShortcutTargetsSync(
  enabled: boolean,
  entries: readonly BotSidebarEntry<Bot, BotGroup, FolderWorkspace>[],
  homeWorkersByHostIdentity: ReadonlyMap<string, BotHomeWorkersEntry>
): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    const targets: VisibleWorktreeShortcutTarget[] = []
    for (const entry of entries) {
      const homeKey = folderWorkspaceKey(entry.home.id)
      if (entry.kind === 'bot') {
        const workers =
          homeWorkersByHostIdentity.get(getFolderWorkspaceHostIdentity(entry.home))?.workers ?? []
        targets.push(...buildBotWindowShortcutTargets(homeKey, entry.bot.hostId, workers))
      } else {
        targets.push({ id: homeKey, executionHostId: entry.group.hostId })
      }
    }
    setVisibleWorktreeShortcutTargets(targets)
    return () => setVisibleWorktreeShortcutTargets(null)
  }, [enabled, entries, homeWorkersByHostIdentity])
}
