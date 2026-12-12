import {
  botPreviewFacts,
  botStatusNeedsAttention
} from '../../../src/shared/bots/bot-collapsed-preview'
import { accessRequestPerson } from '../../../src/shared/bots/bot-access-request'
import type { BotChatFold } from '../../../src/shared/bots/bot-chat-tree'
import { foldBotStatus, type BotRowStatus } from '../../../src/shared/bots/bot-row-status'
import {
  botPurposeSnippet,
  matchBotSearchText,
  type BotSearchRange
} from '../../../src/shared/bots/bot-sidebar-search'
import { botListsUnderRow } from '../../../src/shared/bots/bot-sidebar-tree'
import type { BotSidebarEntryActivity } from '../../../src/shared/bots/bot-sidebar-view'
import {
  botFoldLiveStatus,
  countLiveBotWorkspaces
} from '../../../src/shared/bots/bot-sidebar-workspaces'
import { botTemplateText } from '../../../src/shared/bots/bot-template-text'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { WorktreeStatus } from '../../../src/shared/worktree/row-display/worktree-status-rollup'
import type { Translate } from '../i18n/mobile-i18n'
import { getWorktreeDotStatus } from '../worktree/workspace-list/workspace-list-ordering'
import type {
  Section,
  WorkspaceListItem,
  Worktree
} from '../worktree/workspace-list/workspace-list-types'
import { hostBotTreeKey, type HostBotChatTrees } from './bot-chat-tree-reads'
import { hostBotActivity } from './host-bot-activity'
import { hostBotChatItems } from './host-bot-chat-items'
import { hostBotFoldKey } from './host-bot-fold-key'
import type { ListedHostBots } from './host-bot-listing'
import { botStatusLine, mobileBotAvatarSource } from './host-bot-row-facts'
import { hostBotWorkerLines, type lazyHostBotLineage } from './host-bot-worker-lines'
import { hostBotsKey } from './host-bots-read'
import { readersRows } from './mobile-bot-row-line'

/** A host's name and down word by id, for worker lines on another computer than their bot's. */
export type BotHostNames = ReadonlyMap<ExecutionHostId, { label: string; offline?: string }>

type HostBotEntryInputs = {
  search: string
  drawRow: (row: Worktree) => WorkspaceListItem
  collapsedGroups: ReadonlySet<string>
  pairedHostId: string
  chatTrees: HostBotChatTrees
  chatFolds: Readonly<Record<string, BotChatFold>>
  chatSteps: Readonly<Record<string, number>>
  t: Translate
}

type ListedBotEntry = {
  kind: 'bot'
  id: string
  bot: ListedHostBots['bots'][number] & { hostId: ExecutionHostId }
  home: { id: string; executionHostId: ExecutionHostId; row: Worktree }
}

/** Work a capped list never hides: running, or a needs-you dot (asking, failed, unconfirmed). */
function isLiveStatus(status: WorktreeStatus): boolean {
  return status === 'working' || status === 'monitoring' || botStatusNeedsAttention(status)
}

/** About what a row's line shows of a purpose before it cuts. */
const PURPOSE_SHOWN = 32

function phonePurposeSnippet(
  purpose: string,
  ranges: BotSearchRange[]
): { text: string; ranges: BotSearchRange[] } {
  if ((ranges[0]?.start ?? 0) <= PURPOSE_SHOWN) {
    return { text: purpose, ranges }
  }
  const cut = botPurposeSnippet(purpose, ranges)
  // The snippet leads with a one-unit "…" when it cuts.
  return cut.text.startsWith('…')
    ? {
        text: cut.text.slice(1),
        ranges: cut.ranges.map(({ start, end }) => ({ start: start - 1, end: end - 1 }))
      }
    : cut
}

const matches = (row: Worktree, query: string): boolean =>
  row.displayName.toLowerCase().includes(query)

/** A worker line on a server other than its bot's names it; one on a down server dims. */
function placeWorkerLine(
  line: WorkspaceListItem,
  lineHost: ExecutionHostId,
  botHost: ExecutionHostId,
  hosts: BotHostNames
): WorkspaceListItem {
  const host = hosts.get(lineHost)
  const named =
    lineHost !== botHost && lineHost !== LOCAL_EXECUTION_HOST_ID && host
      ? { hostContextLabel: host.label, hostContextHostId: lineHost }
      : {}
  return {
    row: line.row,
    view: { ...line.view, ...named, ...(host?.offline ? { dimmed: true as const } : {}) }
  }
}

export function hostBotActivityAt(rows: readonly Worktree[]): number {
  return Math.max(0, ...rows.map((row) => row.lastActivityAt ?? 0).filter(Number.isFinite))
}

/** Draws one bot's sidebar entry and records any bot-created workspace identities it hides. */
export function drawHostBotEntry(params: {
  entry: ListedBotEntry
  listing: ListedHostBots
  inputs: HostBotEntryInputs
  query: string
  purposes: ReadonlyMap<string, string> | undefined
  host: { id: ExecutionHostId; label: string; word?: string } | undefined
  hosts: BotHostNames
  hostOf: (row: Worktree) => ExecutionHostId
  identity: (row: Worktree) => string
  lineageOf: ReturnType<typeof lazyHostBotLineage>
  listed: Set<string>
}): {
  entry: ListedBotEntry
  items: WorkspaceListItem[]
  preview: NonNullable<Section['botPreview']>[number]
  activity: BotSidebarEntryActivity
  live: boolean
} | null {
  const { entry, listing, inputs, query, purposes, host, hosts, hostOf, identity, lineageOf } =
    params
  const { bot, home } = entry
  const { hostId, offline } = listing
  const shown = inputs.drawRow
  // Its fold lists every worker; its status counts the reader's own work alone.
  const othersWork = listing.othersWork?.[bot.id]
  const { statusWorkers, allLines, lines, branches } = hostBotWorkerLines({
    listing,
    homeRow: home.row,
    lineage: lineageOf(),
    drawRow: shown,
    paused: bot.paused,
    ...(othersWork ? { others: othersWork } : {})
  })
  if (listing.hideBotCreated) {
    allLines.forEach((line) => params.listed.add(identity(line.row)))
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
  const place = (line: WorkspaceListItem) => placeWorkerLine(line, hostOf(line.row), hostId, hosts)
  // Searching lists matching workspaces flat; a folded or down host's bot lists nothing.
  const tree =
    !listsUnder || query ? undefined : inputs.chatTrees.get(hostBotTreeKey(hostId, bot.id))
  // Until its first read lands it lists nothing, so its rows don't swap under you.
  const chatItems =
    tree === 'loading'
      ? []
      : hostBotChatItems({
          tree,
          branches: branches.map((branch) => ({ id: branch.id, lines: branch.lines.map(place) })),
          home: drawnHome,
          homeIdentity: identity(home.row),
          hostKey: hostBotsKey(inputs.pairedHostId, hostId),
          botId: bot.id,
          folds: inputs.chatFolds,
          steps: inputs.chatSteps,
          dimmed: bot.paused
        })
  // As the desktop's search: a bot whose name doesn't match may match by what it's for, which its row then shows.
  const nameMatches = !query || matchBotSearchText(bot.name, inputs.search) !== null
  const saved = nameMatches ? undefined : purposes?.get(bot.id)
  // A template's purpose is saved in English and reads in the UI language, as on the desktop.
  const purpose = saved ? botTemplateText(saved, inputs.t) : null
  const purposeRanges = purpose ? matchBotSearchText(purpose, inputs.search) : null
  // The row cuts its own end, so the start is cut only for a match past what one line shows,
  // and then without the ellipsis.
  const purposeMatch = purpose && purposeRanges ? phonePurposeSnippet(purpose, purposeRanges) : null
  // A down host shows no live work.
  const workerCounts = countLiveBotWorkspaces(offline ? [] : workspaceStatuses)
  const botFacts = {
    botId: bot.id,
    avatar: mobileBotAvatarSource(bot),
    status,
    dot,
    foldLive: offline ? null : botFoldLiveStatus(workerCounts),
    workspaceIds: [home.row.worktreeId, ...statusWorkers.map((worker) => worker.worktreeId)],
    ...(othersWork ? { othersWork } : {}),
    ...(upNext > 0 ? { upNext } : {}),
    line: {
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
    statusLine: botStatusLine(dot, bot.paused, inputs.t),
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
  const placed = chatItems ?? lines.map(place)
  const shownLines = query ? placed.filter((line) => matches(line.row, query)) : placed
  if (!nameMatches && !purposeMatch && shownLines.length === 0) {
    return null
  }
  return {
    entry,
    items: [botRow, ...(listsUnder ? shownLines : [])],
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
      activityAt: hostBotActivityAt([home.row, ...statusWorkers])
    }
  }
}
