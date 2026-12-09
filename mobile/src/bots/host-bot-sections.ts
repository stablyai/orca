import { isHome } from '../../../src/shared/bots/bot-homes'
import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW
} from '../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { BOTS_GROUP_KEY } from '../../../src/shared/sidebar-list/sections/group-keys'
import { parseWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '../../../src/shared/worktree/host-qualified-identity'
import type {
  BotsListEndLine,
  OfflineBotHost,
  Section,
  Worktree
} from '../worktree/workspace-list/workspace-list-types'
import { resolveWorktreeHostId } from '../worktree/row-presentation/worktree-host-context-labels'
import type { HostBotListing, ListedHostBots } from './host-bot-listing'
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
export function buildHostBotSections(inputs: HostBotSectionInputs): HostBotSections {
  const { listings, t } = inputs
  if (listings.length === 0) {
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
  const hideHomes = (hostId: ExecutionHostId): boolean => {
    let hid = false
    for (const row of inputs.rows) {
      if (row.botHome === true && hostOf(row) === hostId) {
        listedIdentities.add(composeWorktreeHostIdentity(hostId, row.worktreeId))
        hid = true
      }
    }
    return hid
  }
  const unlisted = (hostId: ExecutionHostId, text: string, always: boolean): void => {
    if (hideHomes(hostId) || always) {
      endLines.push({ key: `unlisted:${hostId}`, text })
    }
  }
  const cantReach: OfflineBotHost[] = []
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
      unlisted(
        listing.hostId,
        t('bots.list.readFailed', 'Couldn’t load the bots on {{host}}.', { host }),
        false
      )
      continue
    }
    if (listing.kind === 'unreachable') {
      // Its bots aren't listed until it connects, and their homes don't show as folders meanwhile.
      hideHomes(listing.hostId)
      if (!listing.noBots) {
        cantReach.push({ hostId: listing.hostId, label: host })
      }
      continue
    }
    const hostRows = inputs.rows.filter((row) => hostOf(row) === listing.hostId)
    const drawnHost = drawHostBotEntries(listing, hostRows, inputs, lineageOf, hosts)
    drawn.push(...drawnHost.drawn)
    drawnHost.listed.forEach((identity) => listedIdentities.add(identity))
    total += drawnHost.total
    groupHomes(listing, hostRows).forEach((identity) => listedIdentities.add(identity))
  }
  const offlineLine = cantReachLine(cantReach, t)
  if (offlineLine) {
    endLines.push(offlineLine)
  }
  const newBotHostId = defaultNewBotHostId(listings)
  if (total === 0 && !newBotHostId && endLines.length === 0) {
    return { sections: [], listedIdentities }
  }
  // The paired computer's Bot options order and filter every computer's bots: Manual keeps this
  // computer's, then each server's, in their saved orders. Show paused lifts its filter for a search.
  const saved = local?.kind === 'listed' ? local.view : DEFAULT_BOT_SIDEBAR_VIEW
  const view = searching && inputs.showPaused ? { ...saved, hidePausedBots: false } : saved
  const arranged = arrangeBotSidebarEntries(
    drawn.map((entry) => ({ ...entry.entry, drawn: entry })),
    view,
    ({ drawn: entry }) => entry.activity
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
        ...(total === 0 && newBotHostId
          ? [{ key: 'no-bots', text: t('bots.list.noBotsYet', 'No bots yet.') }]
          : []),
        ...endLines
      ]
  const entryRows = inputs.collapsedGroups.has(BOTS_GROUP_KEY)
    ? []
    : arranged.map((entry, index) => ({
        entry,
        // Each bot or group after the first draws the divider above it.
        items: entry.items.map((item, at) =>
          index > 0 && at === 0
            ? { row: item.row, view: { ...item.view, botDivider: true as const } }
            : item
        )
      }))
  // A search shows every match.
  const capped = searching ? null : capHostBotEntries(entryRows, Date.now())
  return {
    sections: [
      botsSection(t, {
        // What the list shows: rows the options hide leave the count, as on the desktop; a search counts its matches.
        count: arranged.length,
        lines,
        ...(newBotHostId ? { newBotHostId } : {}),
        // Groups are this computer's: New group counts its bots alone, whatever the search hides.
        botCount: local?.kind === 'listed' ? local.bots.length : 0,
        botPreview: arranged.flatMap(({ preview }) => preview ?? []),
        data: entryRows.flatMap(({ items }) => items)
      })
    ],
    listedIdentities,
    ...(capped ? { capped } : {})
  }
}

function botsSection(
  t: Translate,
  parts: {
    count: number
    lines: BotsListEndLine[]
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

/** One server that can't be reached says so by name; several say how many, and name them on tap. */
export function cantReachLine(
  hosts: readonly OfflineBotHost[],
  t: Translate
): BotsListEndLine | null {
  const [only] = hosts
  if (!only) {
    return null
  }
  return hosts.length === 1
    ? {
        key: `unlisted:${only.hostId}`,
        text: t('bots.list.cantReach', 'Can’t reach {{host}}. Its bots show when it’s back.', {
          host: only.label
        }),
        offlineHosts: hosts
      }
    : {
        key: 'unlisted:offline-hosts',
        text: t('bots.list.hostsOffline', '{{count}} hosts offline', { count: hosts.length }),
        offlineHosts: hosts
      }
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
