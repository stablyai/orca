import { isHome } from '../../../src/shared/bots/workspaces/bot-homes'
import { botPreviewFacts } from '../../../src/shared/bots/sidebar/bot-collapsed-preview'
import { hostBotActivity } from './work/host-bot-activity'
import { accessRequestPerson } from '../../../src/shared/bots/access/bot-access-request'
import { getBotSidebarEntries } from '../../../src/shared/bots/sidebar/bot-sidebar-entries'
import { foldBotStatus, type BotRowStatus } from '../../../src/shared/bots/sidebar/bot-row-status'
import {
  botFoldLiveStatus,
  countLiveBotWorkspaces
} from '../../../src/shared/bots/sidebar/bot-sidebar-workspaces'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '../../../src/shared/worktree/host-qualified-identity'
import * as nameSearch from '#shared/palette-match/name-search-match'
import { getWorktreeDotStatus } from '../worktree/workspace-list/workspace-list-ordering'
import type { WorkspaceListItem, Worktree } from '../worktree/workspace-list/workspace-list-types'
import { resolveWorktreeHostId } from '../worktree/row-presentation/worktree-host-context-labels'
import { botMovingText, botStatusLine, mobileBotAvatarSource } from './host-bot-row-facts'
import { matchBotSearchText } from '../../../src/shared/bots/sidebar/bot-sidebar-search'
import { isBotSidebarEntryShown, type BotSidebarView } from '#shared/bots/sidebar/bot-sidebar-view'
import { botTemplateText } from '../../../src/shared/bots/create/bot-template-text'
import type { ListedHostBots } from './host-bot-listing'
import {
  drawHostBotGroupEntry,
  hostAgentsByPaneKey,
  listedHostBotGroups
} from './host-bot-group-row'
import { hostBotWorkerLines, type lazyHostBotLineage } from './work/host-bot-worker-lines'
import { readersRows } from './mobile-bot-row-line'
import { hostBotChatItems } from './host-bot-chat-items'
import { botLineLive } from '../../../src/shared/bots/sidebar/bot-sidebar-chat-groups'
import { hostBotFoldKey } from './host-bot-fold-key'
import { botListsUnderRow } from '../../../src/shared/bots/sidebar/bot-sidebar-tree'
import { hostBotsKey } from './core/host-bots-read'
import { hostBotTreeKey } from './chat-tree/bot-chat-tree-reads'

import {
  isLiveStatus,
  phonePurposeSnippet,
  placeWorkerLine,
  type HostBotSectionInputs,
  type DrawnBotEntry,
  type BotHostNames
} from './host-bot-entries-shared'

export type { HostBotSectionInputs, DrawnBotEntry, BotHostNames }

/** Every ready host's bots, with typo recovery only once no shown bot or group matched exactly on any
 *  host by a row it lists: a match under a bot the options hide, or a folded worker, shows nothing. */
export function drawSearchedHostBots(
  readyHosts: readonly (readonly [ListedHostBots, readonly Worktree[]])[],
  inputs: HostBotSectionInputs,
  lineageOf: ReturnType<typeof lazyHostBotLineage>,
  hosts: BotHostNames,
  view: Pick<BotSidebarView, 'hidePausedBots' | 'hideSleepingBots'>
): ReturnType<typeof drawHostBotEntries>[] {
  const drawHosts = (query: nameSearch.NameSearchQuery | null) =>
    readyHosts.map(([listing, rows]) =>
      drawHostBotEntries(listing, rows, inputs, lineageOf, hosts, query)
    )
  const exactQuery = nameSearch.prepareNameSearchQuery(inputs.search)
  const exactHosts = drawHosts(exactQuery)
  const typoQuery =
    exactQuery &&
    !exactHosts.some((host) =>
      host.drawn.some(
        (drawn) =>
          drawn.searchMatched &&
          isBotSidebarEntryShown(drawn.entry, view, () => drawn.activity.asleep)
      )
    )
      ? nameSearch.withNameSearchTypos(exactQuery)
      : null
  return typoQuery ? drawHosts(typoQuery) : exactHosts
}

/** The host rows that are its groups' homes, which list as rooms, never as folders. */
export function hostGroupHomeIdentities(
  listing: ListedHostBots,
  hostRows: readonly Worktree[]
): string[] {
  if (!listing.groups?.length) {
    return []
  }
  const homes = listing.groups.map((group) => ({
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

/** One host's bots and groups, drawn as rows, and every row identity they take from the projects. */
export function drawHostBotEntries(
  listing: ListedHostBots,
  hostRows: readonly Worktree[],
  inputs: HostBotSectionInputs,
  lineageOf: ReturnType<typeof lazyHostBotLineage>,
  hosts: BotHostNames,
  nameQuery: nameSearch.NameSearchQuery | null
): { drawn: DrawnBotEntry[]; listed: Set<string>; total: number } {
  const shown = inputs.drawRow
  const { hostId } = listing
  const hostKey = hostBotsKey(inputs.pairedHostId, hostId)
  const hostOf = (row: Worktree) => resolveWorktreeHostId(row, inputs.repoHostIdByRepoId)
  const identity = (row: Worktree) => composeWorktreeHostIdentity(hostOf(row), row.worktreeId)
  const folderHomes = hostRows.flatMap((row) => {
    if (row.workspaceKind !== 'folder-workspace') {
      return []
    }
    const scope = parseWorkspaceKey(row.worktreeId)
    return scope?.type === 'folder'
      ? [{ id: scope.folderWorkspaceId, executionHostId: hostId, row }]
      : []
  })
  const entries = getBotSidebarEntries(
    listing.bots.map((bot) => ({ ...bot, hostId })),
    listedHostBotGroups(listing.groups, hostId),
    folderHomes
  )
  let agentByPaneKey: ReturnType<typeof hostAgentsByPaneKey> | undefined
  const query = inputs.search.trim().toLowerCase()
  const purposes = query && hostId === LOCAL_EXECUTION_HOST_ID ? inputs.purposes : undefined
  const listed = new Set<string>()
  const drawn: DrawnBotEntry[] = []
  const offline = listing.offline
  const host =
    hostId === LOCAL_EXECUTION_HOST_ID
      ? undefined
      : { id: hostId, label: listing.hostLabel, ...(offline ? { word: offline } : {}) }
  const activityAt = (rows: readonly Worktree[]): number =>
    Math.max(0, ...rows.map((row) => row.lastActivityAt ?? 0).filter(Number.isFinite))
  for (const entry of entries) {
    const { home } = entry
    listed.add(identity(home.row))
    if (entry.kind === 'group') {
      const { group, hostId: groupHostId } = entry.group
      if (!query || matchBotSearchText(group.name, inputs.search)) {
        agentByPaneKey ??= hostAgentsByPaneKey(hostRows)
        drawn.push({
          ...drawHostBotGroupEntry({
            group,
            hostId: groupHostId,
            hostKey,
            hostLabel: listing.hostLabel,
            offline,
            drawnHome: shown(home.row),
            sectionListKey: `bot-group:${identity(home.row)}`,
            bots: listing.bots,
            agentByPaneKey,
            homeRow: home.row,
            homeActivityAt: activityAt([home.row])
          }),
          ...(nameQuery ? { searchMatched: true } : {})
        })
      }
      continue
    }
    const { bot } = entry
    // Its fold lists every worker; its status counts the reader's own work alone.
    const othersWork = listing.othersWork?.[bot.id]
    const { statusWorkers, allLines, lines, chatBranches } = hostBotWorkerLines({
      listing,
      botId: bot.id,
      homeId: home.id,
      homeRow: home.row,
      lineage: lineageOf(),
      drawRow: shown,
      paused: bot.paused,
      ...(othersWork ? { others: othersWork } : {})
    })
    if (listing.hideBotCreated) {
      allLines.forEach((line) => listed.add(identity(line.row)))
    }

    const groupKey = hostBotFoldKey(hostId, home.id)
    // The bot's own workspaces count, as on the desktop; their children only show under them.
    const own = getWorktreeDotStatus(home.row)
    const workspaceStatuses = statusWorkers.map(getWorktreeDotStatus)
    const preview = botPreviewFacts({
      own,
      workspaces: workspaceStatuses,
      homeUnread: home.row.unread,
      paused: bot.paused
    })
    const status = foldBotStatus(preview.status, bot.paused)
    const upNext = offline ? 0 : (listing.unseen?.[bot.id] ?? 0)
    const needsYou = listing.needsYou?.[bot.id] ?? 0
    // A down host's requests are its last read, so its line leaves them out.
    const access = offline
      ? []
      : (listing.accessRequests ?? []).filter((request) => request.botId === bot.id)
    // A down host's bot is its row alone, as on the desktop: no client keeps its chats.
    const listsUnder = botListsUnderRow({
      folded: inputs.collapsedGroups.has(groupKey),
      hostDown: Boolean(offline)
    })
    // The row's own dot and words are its own turn; its workspaces' work shows on the fold, as on the desktop.
    // A down host's last read is not live: no dot, no fold status.
    const dot: BotRowStatus = offline ? 'inactive' : foldBotStatus(own, bot.paused)
    const drawnHome = shown(home.row)
    const place = (line: WorkspaceListItem) =>
      placeWorkerLine(line, hostOf(line.row), hostId, hosts)
    // Searching lists matching workspaces flat; a folded or down host's bot lists nothing.
    const tree =
      !listsUnder || query ? undefined : inputs.chatTrees.get(hostBotTreeKey(hostId, bot.id))
    // Until its first read lands it lists nothing, so its rows don't swap under you.
    let placed: WorkspaceListItem[]
    if (tree === 'loading' || (!listsUnder && !query)) {
      placed = []
    } else if (tree?.chats.length) {
      placed = hostBotChatItems({
        tree,
        ownChats: listing.ownChats?.[bot.id],
        branches: chatBranches(place),
        home: drawnHome,
        homeIdentity: identity(home.row),
        hostKey,
        botId: bot.id,
        folds: inputs.chatFolds,
        steps: inputs.chatSteps,
        dimmed: bot.paused,
        lineLive: botLineLive(
          statusWorkers.map((worker) => [worker.worktreeId, getWorktreeDotStatus(worker)])
        )
      })
    } else {
      placed = lines.map(place)
    }
    // As the desktop's search: a bot whose name doesn't match may match by what it's for, which its row then shows.
    const nameMatches = !query || matchBotSearchText(bot.name, inputs.search) !== null
    const saved = nameMatches ? undefined : purposes?.get(bot.id)
    // A template's purpose is saved in English and reads in the UI language, as on the desktop.
    const purpose = saved ? botTemplateText(saved, inputs.t) : null
    const purposeRanges = purpose ? matchBotSearchText(purpose, inputs.search) : null
    // The row cuts its own end, so the start is cut only for a match past what one line shows,
    // and then without the ellipsis.
    const purposeMatch =
      purpose && purposeRanges ? phonePurposeSnippet(purpose, purposeRanges) : null
    // A down host shows no live work.
    const workerCounts = countLiveBotWorkspaces(offline ? [] : workspaceStatuses)
    const botFacts = {
      botId: bot.id,
      avatar: mobileBotAvatarSource(bot, hostKey),
      status,
      dot,
      foldLive: offline ? null : botFoldLiveStatus(workerCounts),
      workspaceIds: [home.row.worktreeId, ...statusWorkers.map((worker) => worker.worktreeId)],
      ...(othersWork ? { othersWork } : {}),
      ...(upNext > 0 ? { upNext } : {}),
      line: {
        moving: bot.movingTo ? botMovingText(bot.movingTo, inputs.t) : null,
        chatSessionId: bot.chatSessionId ?? null,
        chatStartedAt: bot.chatStartedAt,
        links: listing.links?.[home.id] ?? [],
        ...(listing.ownChats?.[bot.id] ? { chats: listing.ownChats[bot.id] } : {}),
        waits: listing.waits?.[bot.id] ?? [],
        workers: workerCounts,
        // As the desktop's line counts them: its items and the people asking, beside its rows' asks.
        itemsNeedingYou: needsYou + access.length
      },
      ...(access[0] ? { askedForAccess: accessRequestPerson(access[0]) } : {}),
      statusLine: botStatusLine(dot, bot, inputs.t),
      ...(purposeMatch ? { searchPurpose: purposeMatch } : {}),
      paused: bot.paused,
      ...(host ? { host } : {})
    }
    const botRow: WorkspaceListItem = {
      row: { ...drawnHome.row, displayName: bot.name },
      view: {
        ...drawnHome.view,
        sectionListKey: `bot:${identity(home.row)}`,
        lineageDepth: 0,
        projectGroupDepth: 0,
        inFolderScanGroup: false,
        lineageGroupKey: groupKey,
        lineageChildCount: offline
          ? 0
          : lines.filter((line) => line.view.projectGroupDepth === 1).length,
        lineageCollapsed: inputs.collapsedGroups.has(groupKey),
        ...(bot.paused || offline ? { dimmed: true } : {}),
        botFacts
      }
    }
    const shownLines = nameQuery
      ? placed.filter((l) => nameSearch.nameSearchMatches(nameQuery, [l.row.displayName]))
      : placed
    if (!nameMatches && !purposeMatch && shownLines.length === 0) {
      continue
    }
    const listedLines = listsUnder ? shownLines : []
    drawn.push({
      entry,
      items: [botRow, ...listedLines],
      ...(nameQuery && (nameMatches || purposeMatch || listedLines.length > 0)
        ? { searchMatched: true }
        : {}),
      // Every listed workspace counts, nested ones too: Hide bot workspaces lists them under this bot alone.
      live:
        !offline &&
        [home.row, ...allLines.map((line) => line.row)].some((row) =>
          isLiveStatus(getWorktreeDotStatus(row))
        ),
      preview: {
        ...preview,
        // What its row's Needs you count reads, which the folded header adds up; a down host's is
        // its last read, not live.
        needs: offline
          ? { line: {}, agents: [] }
          : { line: botFacts.line, agents: readersRows(home.row.agents ?? [], othersWork) },
        // A down host's bots carry no live mark.
        ...(offline ? { status: 'inactive' as const, attention: false, unread: false } : {})
      },
      activity: {
        ...hostBotActivity(preview, botFacts.line, offline, [drawnHome, ...lines]),
        // Other people's work never moves it up the list.
        activityAt: activityAt([home.row, ...statusWorkers])
      }
    })
  }
  return { drawn, listed, total: entries.length }
}
