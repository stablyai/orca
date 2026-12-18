import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { DrawnBotEntry } from './host-bot-entries-shared'
import type { HostBotListing, ListedHostBots } from './host-bot-listing'
import { parseForeignPairedBotHostId } from './foreign-paired-bot-host-id'

export type BotFolderHomeEntry = {
  id: string
  executionHostId: ExecutionHostId
  row: Worktree
}

/**
 * Synthesizes minimal folder-workspace rows for listed bots whose home workspace row isn't in
 * `folderHomes` yet (for example bots from another directly paired host, or a relayed server whose
 * folder catalog hasn't loaded yet) so `getBotSidebarEntries` never silently drops them.
 */
export function withFallbackBotFolderHomes(
  listing: ListedHostBots,
  folderHomes: readonly BotFolderHomeEntry[]
): BotFolderHomeEntry[] {
  if (listing.hostId === LOCAL_EXECUTION_HOST_ID || listing.bots.length === 0) {
    return [...folderHomes]
  }
  const present = new Set(folderHomes.map((home) => home.id))
  const extra: BotFolderHomeEntry[] = []
  const lastChatByBot =
    'lastChatActivityAt' in listing &&
    listing.lastChatActivityAt &&
    typeof listing.lastChatActivityAt === 'object'
      ? (listing.lastChatActivityAt as Readonly<Record<string, number>>)
      : undefined
  for (const bot of listing.bots) {
    if (present.has(bot.folderWorkspaceId)) {
      continue
    }
    present.add(bot.folderWorkspaceId)
    const activityAt = Math.max(
      lastChatByBot?.[bot.id] ?? 0,
      typeof bot.createdAt === 'number' ? bot.createdAt : 0
    )
    const row: Worktree = {
      worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
      repoId: `folder:${bot.folderWorkspaceId}`,
      repo: bot.name,
      displayName: bot.name,
      branch: '',
      path: '',
      linkedPR: null,
      isPinned: false,
      liveTerminalCount: 0,
      hasAttachedPty: false,
      hostId: listing.hostId,
      workspaceKind: 'folder-workspace',
      botHome: true,
      lastActivityAt: activityAt,
      unread: false
    }
    extra.push({ id: bot.folderWorkspaceId, executionHostId: listing.hostId, row })
  }
  return extra.length === 0 ? [...folderHomes] : [...folderHomes, ...extra]
}

function drawnBotIdentityKey(entry: DrawnBotEntry): string | null {
  if (entry.entry.kind !== 'bot') {
    return null
  }
  const first = entry.items[0]
  const botId = first?.view.botFacts?.botId
  const worktreeId = first?.row.worktreeId
  return botId && worktreeId ? `${botId}\0${worktreeId}` : null
}

function drawnBotRouteRank(entry: DrawnBotEntry): [number, number, number, number] {
  const first = entry.items[0]
  const hostId = first?.row.hostId ?? LOCAL_EXECUTION_HOST_ID
  const online = first?.view.botFacts?.host?.word === undefined ? 1 : 0
  // Prefer local host (2), then another directly paired host (1), then relayed twin (0).
  const route =
    hostId === LOCAL_EXECUTION_HOST_ID ? 2 : parseForeignPairedBotHostId(hostId) !== null ? 1 : 0
  const hasAttention = entry.activity.signal === 'attention' ? 1 : 0
  const activityAt = entry.activity.activityAt
  return [online, route, hasAttention, activityAt]
}

function isBetterDrawnBot(next: DrawnBotEntry, current: DrawnBotEntry): boolean {
  const a = drawnBotRouteRank(next)
  const b = drawnBotRouteRank(current)
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return a[i]! > b[i]!
    }
  }
  return false
}

/**
 * Deduplicates drawn bot entries across local, relayed, and other directly paired hosts by
 * `(botId, worktreeId)`, preferring online over offline and direct over relayed.
 */
export function dedupeDrawnBotEntries(drawn: readonly DrawnBotEntry[]): DrawnBotEntry[] {
  if (drawn.length <= 1) {
    return [...drawn]
  }
  const bestByKey = new Map<string, DrawnBotEntry>()
  for (const item of drawn) {
    const key = drawnBotIdentityKey(item)
    if (!key) {
      continue
    }
    const existing = bestByKey.get(key)
    if (!existing || isBetterDrawnBot(item, existing)) {
      bestByKey.set(key, item)
    }
  }
  return drawn.filter((item) => {
    const key = drawnBotIdentityKey(item)
    return !key || bestByKey.get(key) === item
  })
}

/**
 * Merges the viewed host's listings (local + relayed) with listings from other directly paired
 * hosts, dropping any foreign listing whose installationId is already represented by a live local
 * or relayed listing (or whose bots are all already present).
 */
export function mergeMultiHostBotListings(
  primaryListings: readonly HostBotListing[],
  otherPairedListings: readonly ListedHostBots[]
): HostBotListing[] {
  if (otherPairedListings.length === 0) {
    return [...primaryListings]
  }
  const coveredInstallations = new Set<string>()
  const coveredBotKeys = new Set<string>()
  for (const listing of primaryListings) {
    if (listing.kind !== 'listed') {
      continue
    }
    if (listing.installationId && !listing.offline) {
      coveredInstallations.add(listing.installationId)
    }
    if (!listing.offline) {
      for (const bot of listing.bots) {
        coveredBotKeys.add(`${bot.id}\0${bot.folderWorkspaceId}`)
      }
    }
  }
  const extra: HostBotListing[] = []
  for (const foreign of otherPairedListings) {
    if (foreign.bots.length === 0) {
      continue
    }
    if (foreign.installationId && coveredInstallations.has(foreign.installationId)) {
      continue
    }
    const unseenBots = foreign.bots.filter(
      (bot) => !coveredBotKeys.has(`${bot.id}\0${bot.folderWorkspaceId}`)
    )
    if (unseenBots.length === 0) {
      continue
    }
    extra.push(
      unseenBots.length === foreign.bots.length ? foreign : { ...foreign, bots: unseenBots }
    )
  }
  return extra.length === 0 ? [...primaryListings] : [...primaryListings, ...extra]
}
