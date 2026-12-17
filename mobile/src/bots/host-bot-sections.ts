import { isHome } from '../../../src/shared/bots/bot-homes'
import { mobileAgentActivity } from './host-bot-listing-activity'
import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarSortBy
} from '../../../src/shared/bots/bot-sidebar-view'
import type { WorkspaceSortBy } from '../../../src/shared/workspace-view/workspace-view-options'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { BOTS_GROUP_KEY } from '../../../src/shared/sidebar-list/sections/group-keys'
import { parseWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '../../../src/shared/worktree/host-qualified-identity'
import type {
  BotsListEndLine,
  Section,
  WorkspaceListItem,
  Worktree
} from '../worktree/workspace-list/workspace-list-types'
import { resolveWorktreeHostId } from '../worktree/row-presentation/worktree-host-context-labels'
import {
  hostBotUnreachableLine,
  type HostBotListing,
  type ListedHostBots
} from './host-bot-listing'
import {
  drawHostBotEntries,
  type BotHostNames,
  type DrawnBotEntry,
  type HostBotSectionInputs
} from './host-bot-entries'
import { lazyHostBotLineage } from './host-bot-worker-lines'
import type { Translate } from '../i18n/mobile-i18n'
import { capHostBotEntries, type HostBotsCap } from './host-bots-cap'

export type { HostBotListing } from './host-bot-listing'
export type { HostBotSectionInputs } from './host-bot-entries'

export type HostBotSections = {
  sections: Section[]
  /** Host identities the Bots section lists, which the project list leaves out before it plans. */
  listedIdentities: ReadonlySet<string>
  /** A search's paused bots the options hide, when they are its only bot matches. */
  pausedMatches?: number
  /** The section's rows as a phone first draws a long list; the full rows stay in `sections`. */
  capped?: HostBotsCap
}

const NO_BOTS: HostBotSections = { sections: [], listedIdentities: new Set() }

export function hostBotSortBy(
  local: HostBotListing | undefined,
  sortBy: WorkspaceSortBy | undefined
): BotSidebarSortBy {
  // Project has no meaning for a bot or room, so keep the computer's Bots sort in that mode.
  return sortBy && sortBy !== 'repo'
    ? sortBy
    : (local?.kind === 'listed' ? local.view : DEFAULT_BOT_SIDEBAR_VIEW).sortBy
}

/** The computer "+" makes a bot on first: this one, else the first that takes one. */
export function defaultNewBotHostId(listings: readonly HostBotListing[]): ExecutionHostId | null {
  const takers = listings.filter(
    (listing): listing is ListedHostBots =>
      listing.kind === 'listed' && !listing.createRefusal && !listing.offline
  )
  return (
    takers.find((listing) => listing.hostId === LOCAL_EXECUTION_HOST_ID)?.hostId ??
    takers[0]?.hostId ??
    null
  )
}

/** The one Bots section over this computer and every server it relays, and the rows it lists,
 *  which the project list leaves out as the desktop's does. */
export function buildHostBotSections(
  inputs: HostBotSectionInputs,
  now = Date.now()
): HostBotSections {
  const { listings, t } = inputs
  const loading = inputs.loading === true
  const showLoading = inputs.showLoading ?? loading
  const discoveryFailed = inputs.discoveryFailed === true
  if (listings.length === 0 && !showLoading && !discoveryFailed) {
    return NO_BOTS
  }
  const local = listings.find((listing) => listing.hostId === LOCAL_EXECUTION_HOST_ID)
  // The paired computer's Bots switch, off, hides every bot, as its sidebar does; a failed read never does.
  const botsOff = local?.kind === 'listed' && local.createRefusal === 'bots-off'
  const hostOf = (row: Worktree) => resolveWorktreeHostId(row, inputs.repoHostIdByRepoId)
  const listedIdentities = new Set<string>()
  const endLines: BotsListEndLine[] = []
  /** A host whose bots don't list keeps the homes it marks out of its folders, and says why in one
   *  line. A host too old to mark them can't be told apart from real folders. */
  const unlisted = (hostId: ExecutionHostId, text: string, always: boolean): void => {
    let hid = false
    for (const row of inputs.rows) {
      if (row.botHome === true && hostOf(row) === hostId) {
        listedIdentities.add(composeWorktreeHostIdentity(hostId, row.worktreeId))
        hid = true
      }
    }
    if (hid || always) {
      endLines.push({ key: `unlisted:${hostId}`, text })
    }
  }
  const searching = inputs.search.trim().length > 0
  if (botsOff) {
    groupHomes(
      local,
      inputs.rows.filter((row) => hostOf(row) === LOCAL_EXECUTION_HOST_ID)
    ).forEach((identity) => listedIdentities.add(identity))
    unlisted(
      LOCAL_EXECUTION_HOST_ID,
      t('bots.list.offEnd', 'Bots are off on {{host}}.', { host: local.hostLabel }),
      false
    )
    // A search shows only what matches, so its line waits.
    return endLines.length > 0 && !searching
      ? { sections: [botsSection(t, { count: 0, lines: endLines, data: [] })], listedIdentities }
      : { sections: [], listedIdentities }
  }
  const lineageOf = lazyHostBotLineage(
    inputs.rows,
    inputs.lineageStores,
    hostOf,
    new Map(
      listings.flatMap((listing) =>
        listing.kind === 'listed' ? [[listing.hostId, listing.workspaceLineage] as const] : []
      )
    )
  )
  const hosts: BotHostNames = new Map(
    listings.map((listing) => [
      listing.hostId,
      {
        label: listing.hostLabel,
        ...(listing.kind === 'listed' && listing.offline ? { offline: listing.offline } : {})
      }
    ])
  )
  const drawn: DrawnBotEntry[] = []
  let total = 0
  for (const listing of listings) {
    const host = listing.hostLabel
    if (listing.kind === 'update-needed') {
      unlisted(
        listing.hostId,
        t('bots.list.updateToSee', 'Update Orca on {{host}} to see its bots.', { host }),
        true
      )
      continue
    }
    if (listing.kind === 'read-failed') {
      const text = t('bots.list.readFailed', 'Couldn’t load bots on {{host}}. Pull to retry.', {
        host
      })
      if (listing.keepFoldersInProjects) {
        // A ready server's failed read keeps its folders in Projects while surfacing pull-to-retry.
        endLines.push({ key: `unlisted:${listing.hostId}`, text })
      } else {
        unlisted(listing.hostId, text, true)
      }
      continue
    }
    if (listing.kind === 'unreachable') {
      // Marked bot homes stay out of Projects during relay unavailability.
      unlisted(listing.hostId, hostBotUnreachableLine(listing.reason, host, t), true)
      continue
    }
    const hostRows = inputs.rows.filter((row) => hostOf(row) === listing.hostId)
    const drawnHost = drawHostBotEntries(listing, hostRows, inputs, lineageOf, hosts, now)
    drawn.push(...drawnHost.drawn)
    drawnHost.listed.forEach((identity) => listedIdentities.add(identity))
    total += drawnHost.total
    groupHomes(listing, hostRows).forEach((identity) => listedIdentities.add(identity))
  }
  if (discoveryFailed) {
    endLines.push({
      key: 'relay-discovery-failed',
      text: t('bots.list.discoveryFailed', 'Couldn’t check servers. Pull to retry.')
    })
  }
  const suppressEmptyActions = total === 0 && loading
  const newBotHostId = suppressEmptyActions ? null : defaultNewBotHostId(listings)
  if (total === 0 && !newBotHostId && endLines.length === 0 && !showLoading) {
    return { sections: [], listedIdentities }
  }
  // Manual keeps the paired computer's, then each server's, saved order.
  const saved = local?.kind === 'listed' ? local.view : DEFAULT_BOT_SIDEBAR_VIEW
  const view = {
    ...saved,
    sortBy: hostBotSortBy(local, inputs.sortBy),
    hidePausedBots: saved.hidePausedBots && !(searching && inputs.showPaused)
  }
  const arranged = arrangeBotSidebarEntries(
    drawn.map((entry) => ({ ...entry.entry, drawn: entry })),
    view,
    ({ drawn: entry }) =>
      inputs.sortBy === 'smart' ? mobileAgentActivity(entry.activity) : entry.activity
  ).map(({ drawn: entry }) => entry)
  // Matching paused bots the options hide are counted, as the desktop's search does.
  const pausedMatches =
    searching && view.hidePausedBots
      ? drawn.filter(({ entry }) => entry.kind === 'bot' && entry.bot.paused).length
      : 0
  // Nothing shown matches: the section goes, so the list's no-match view shows (with Show paused
  // when paused bots matched) unless a workspace matches.
  if (searching && arranged.length === 0) {
    return { sections: [], listedIdentities, pausedMatches }
  }
  const lines = searching
    ? pausedMatches > 0
      ? [{ key: 'paused-matches', text: pausedMatchesLine(pausedMatches, t) }]
      : []
    : [
        ...(total === 0 && newBotHostId && !loading && endLines.length === 0
          ? [{ key: 'no-bots', text: t('bots.list.noBotsYet', 'No bots yet.') }]
          : []),
        ...endLines
      ]
  // Paused bots fold into one section after the rest; a search lists its matches in place.
  const isPaused = ({ entry }: DrawnBotEntry) => entry.kind === 'bot' && entry.bot.paused
  const paused = searching ? [] : arranged.filter(isPaused)
  const active = paused.length > 0 ? arranged.filter((entry) => !isPaused(entry)) : arranged
  const sectionFolded = inputs.collapsedGroups.has(BOTS_GROUP_KEY)
  const entryRows = sectionFolded ? [] : withBotDividers(active)
  const pausedOpen = inputs.pausedOpen === true
  const pausedItems =
    sectionFolded || paused.length === 0
      ? []
      : [
          pausedHeader(paused, pausedOpen),
          ...(pausedOpen ? withBotDividers(paused).flatMap(({ items }) => items) : [])
        ]
  // A search shows every match.
  const cap = searching ? null : capHostBotEntries(entryRows, view.sortBy === 'recent')
  const capped = cap ? { ...cap, data: [...cap.data, ...pausedItems] } : null
  return {
    sections: [
      botsSection(t, {
        // What the list shows: rows the options hide leave the count, as on the desktop; a search counts its matches.
        count: arranged.length,
        lines,
        ...(showLoading && !searching ? { loading: true } : {}),
        ...(newBotHostId ? { newBotHostId } : {}),
        // Groups are this computer's: New group counts its bots alone, whatever the search hides.
        botCount: local?.kind === 'listed' ? local.bots.length : 0,
        botPreview: arranged.flatMap(({ preview }) => preview ?? []),
        data: [...entryRows.flatMap(({ items }) => items), ...pausedItems]
      })
    ],
    listedIdentities,
    ...(capped ? { capped } : {})
  }
}

/** Each bot or group after the first draws the divider above it. */
function withBotDividers(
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

/** The Paused section's header: how many, the first few faces, and what they need. */
function pausedHeader(paused: readonly DrawnBotEntry[], open: boolean): WorkspaceListItem {
  const first = paused[0].items[0]
  return {
    // The row it borrows is never drawn; not active, so the list's scroll never targets it.
    row: { ...first.row, isActive: false },
    view: {
      sectionListKey: 'bots-paused',
      botsPaused: {
        count: paused.length,
        open,
        faces: paused.slice(0, 3).flatMap(({ items }) => {
          const facts = items[0]?.view.botFacts
          return facts ? [{ id: facts.botId, avatar: facts.avatar }] : []
        }),
        needs: paused.flatMap(({ preview }) => (preview ? [preview.needs] : []))
      }
    }
  }
}

function botsSection(
  t: Translate,
  parts: {
    count: number
    lines: BotsListEndLine[]
    loading?: boolean
    newBotHostId?: ExecutionHostId
    botCount?: number
    botPreview?: NonNullable<Section['botPreview']>
    data: Section['data']
  }
): Section {
  const { lines, botPreview = [], ...rest } = parts
  return {
    key: BOTS_GROUP_KEY,
    title: t('bots.section.title', 'Bots'),
    ...rest,
    ...(lines.length > 0 ? { endLines: lines } : {}),
    botPreview
  }
}

/** The host rows that are its groups' homes, which list as rooms, never as folders. */
function groupHomes(listing: ListedHostBots, hostRows: readonly Worktree[]): string[] {
  const homes = (listing.groups ?? []).map((group) => ({
    folderWorkspaceId: group.folderWorkspaceId,
    hostId: listing.hostId
  }))
  return hostRows.flatMap((row) => {
    const scope = parseWorkspaceKey(row.worktreeId)
    return scope?.type === 'folder' &&
      isHome({ id: scope.folderWorkspaceId, executionHostId: listing.hostId }, homes)
      ? [composeWorktreeHostIdentity(listing.hostId, row.worktreeId)]
      : []
  })
}

function pausedMatchesLine(count: number, t: Translate): string {
  return count === 1
    ? t('bots.search.pausedMatches_one', '{{count}} paused match', { count })
    : t('bots.search.pausedMatches_other', '{{count}} paused matches', { count })
}

/** Whether a row stays in the project list: not one the Bots section lists. */
export function isProjectListRow(
  row: Worktree,
  listedIdentities: ReadonlySet<string>,
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
): boolean {
  return !listedIdentities.has(
    composeWorktreeHostIdentity(resolveWorktreeHostId(row, repoHostIdByRepoId), row.worktreeId)
  )
}
