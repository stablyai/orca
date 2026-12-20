import type { BotSidebarView } from '../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import type { Translate } from '../i18n/mobile-i18n'
import { agentRowTimeAt } from '../worktree/agent-lineage/agent-row-display'
import type { WorkspaceListItem, Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { DrawnBotEntry } from './host-bot-entries-shared'
import type { HostBotListing, ListedHostBots } from './host-bot-listing'
import { parseForeignPairedBotHostId } from './foreign-paired-bot-host-id'
import { mobileBotRowLine, readersRows } from './mobile-bot-row-line'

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
 * Aligns each bot entry's `activityAt` with its displayed chat/agent timestamp (`mobileBotRowLine`
 * `line.at`, else real agent timestamps) so daemon-restart folder timestamps never scramble order.
 */
export function alignHostBotSortActivity(
  drawn: readonly DrawnBotEntry[],
  now: number,
  t: Translate
): DrawnBotEntry[] {
  return drawn.map((item) => {
    if (item.entry.kind !== 'bot') {
      return item
    }
    const first = item.items[0]
    const botFacts = first?.view.botFacts
    const agents = first?.row.agents ?? []
    if (!botFacts || agents.length === 0) {
      return item
    }
    const line = mobileBotRowLine(botFacts, agents, now, t)
    const lineAt = line?.kind === 'activity' && line.at !== null && line.at > 0 ? line.at : null
    const ownAgents = readersRows(agents, botFacts.othersWork)
    const agentMax = Math.max(0, ...ownAgents.map(agentRowTimeAt))
    const resolvedAt = lineAt ?? (agentMax > 0 ? agentMax : item.activity.activityAt)
    return resolvedAt === item.activity.activityAt
      ? item
      : { ...item, activity: { ...item.activity, activityAt: resolvedAt } }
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
  const coveredLocalInstallations = new Set<string>()
  const coveredLocalBotKeys = new Set<string>()
  for (const listing of primaryListings) {
    if (listing.kind !== 'listed' || listing.offline) {
      continue
    }
    // Only local (direct) primary listings preempt foreign directly-paired twins; relayed primary
    // listings are kept alongside foreign direct twins so dedupeDrawnBotEntries can rank routes.
    if (listing.hostId === LOCAL_EXECUTION_HOST_ID) {
      if (listing.installationId) {
        coveredLocalInstallations.add(listing.installationId)
      }
      for (const bot of listing.bots) {
        coveredLocalBotKeys.add(`${bot.id}\0${bot.folderWorkspaceId}`)
      }
    }
  }
  const extra: HostBotListing[] = []
  for (const foreign of otherPairedListings) {
    if (foreign.bots.length === 0) {
      continue
    }
    if (foreign.installationId && coveredLocalInstallations.has(foreign.installationId)) {
      continue
    }
    const unseenBots = foreign.bots.filter(
      (bot) => !coveredLocalBotKeys.has(`${bot.id}\0${bot.folderWorkspaceId}`)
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

/** When bots span multiple machines and none have a saved manual drag order, default manual to smart. */
export function resolveEffectiveHostBotView(
  view: BotSidebarView,
  listings: readonly HostBotListing[]
): BotSidebarView {
  if (view.sortBy !== 'manual') {
    return view
  }
  const hostsWithBots = new Set<ExecutionHostId>()
  for (const listing of listings) {
    if (listing.kind !== 'listed') {
      continue
    }
    if (listing.bots.length > 0 || (listing.groups?.length ?? 0) > 0) {
      hostsWithBots.add(listing.hostId)
    }
    const hasOrder = (item: object) =>
      'sidebarOrder' in item &&
      typeof (item as { sidebarOrder?: unknown }).sidebarOrder === 'number'
    if (listing.bots.some(hasOrder) || (listing.groups ?? []).some(hasOrder)) {
      return view
    }
  }
  return hostsWithBots.size > 1 ? { ...view, sortBy: 'smart' } : view
}

/** Each bot or group after the first draws the divider above it. */
export function withBotDividers(
  entries: readonly DrawnBotEntry[]
): { entry: DrawnBotEntry; items: WorkspaceListItem[] }[] {
  return entries.map((entry, index) => ({
    entry,
    items: entry.items.map((item, at) =>
      index > 0 && at === 0
        ? { row: item.row, view: { ...item.view, botDivider: true as const } }
        : item
    )
  }))
}
