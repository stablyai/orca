import type {
  Section,
  WorkspaceListItem,
  Worktree
} from '../worktree/workspace-list/workspace-list-types'
import type { Translate } from '../i18n/mobile-i18n'
import type { BotSidebarEntryActivity } from '../../../src/shared/bots/sidebar/bot-sidebar-view'
import type { WorktreeStatus } from '../../../src/shared/worktree/row-display/worktree-status-rollup'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { MobileLineageStores } from '../worktree/agent-lineage/mobile-workspace-lineage'
import type { HostBotListing } from './host-bot-listing'
import type { BotChatFold } from '../../../src/shared/bots/chat-tree/bot-chat-tree'
import type { HostBotChatTrees } from './chat-tree/bot-chat-tree-reads'
import { botStatusNeedsAttention } from '../../../src/shared/bots/sidebar/bot-collapsed-preview'
import {
  botPurposeSnippet,
  type BotSearchRange
} from '../../../src/shared/bots/sidebar/bot-sidebar-search'

export type HostBotSectionInputs = {
  /** Every live row on the host page, unfiltered, so a bot's lines show whatever the filters hide. */
  rows: readonly Worktree[]
  listings: readonly HostBotListing[]
  /** First bot reads or relay discovery are still in flight (guards empty copy and premature "+"). */
  loading?: boolean
  /** Delayed visible loading indicator (~200 ms); defaults to `loading`. */
  showLoading?: boolean
  /** Relay discovery completed with no fresh snapshot for this connection. */
  discoveryFailed?: boolean
  collapsedGroups: ReadonlySet<string>
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
  search: string
  /** The search shows paused bots the Bot options hide. */
  showPaused?: boolean
  /** The Paused section lists its bots; folded, it is its header alone. */
  pausedOpen?: boolean
  /** The rows' places last time, and those a capped list drew, kept until the bots' state is live. */
  heldRows?: { places: ReadonlyMap<string, number>; capped: ReadonlySet<string> }
  /** What this computer's bots are for, by id, read while searching; a bot also matches by it. */
  purposes?: ReadonlyMap<string, string>
  /** How the list draws a row, e.g. this phone's highlight. */
  drawRow: (row: Worktree) => WorkspaceListItem
  lineageStores?: MobileLineageStores
  /** The paired host's route id, which each host's chat folds are kept under (`hostBotsKey`). */
  pairedHostId: string
  /** Each unfolded bot's chats; a bot with none read lists its workspaces flat. */
  chatTrees: HostBotChatTrees
  /** This phone's chat folds and worker paging steps, by \`botChatFoldKey\`. */
  chatFolds: Readonly<Record<string, BotChatFold>>
  chatSteps: Readonly<Record<string, number>>
  t: Translate
}

/** One bot or group of one host, drawn, before the one list arranges them. */
export type DrawnBotEntry = {
  entry:
    | { kind: 'bot'; bot: { name: string; paused: boolean } }
    | { kind: 'group'; group: { name: string } }
  items: WorkspaceListItem[]
  preview?: NonNullable<Section['botPreview']>[number]
  activity: BotSidebarEntryActivity
  /** Its agents or any workspace it lists are working or asking now, so a capped list keeps it. */
  live: boolean
  /** A row it lists matched the search: its name, its purpose or a workspace under it. */
  searchMatched?: boolean
}

/** A host's name and down word by id, for worker lines on another computer than their bot's. */
export type BotHostNames = ReadonlyMap<ExecutionHostId, { label: string; offline?: string }>

export function botHostNames(listings: readonly HostBotListing[]): BotHostNames {
  return new Map(
    listings.map((listing) => [
      listing.hostId,
      {
        label: listing.hostLabel,
        ...(listing.kind === 'listed' && listing.offline ? { offline: listing.offline } : {})
      }
    ])
  )
}

/** Work a capped list never hides: running, or a needs-you dot (asking, failed, unconfirmed). */
export function isLiveStatus(status: WorktreeStatus): boolean {
  return status === 'working' || status === 'monitoring' || botStatusNeedsAttention(status)
}

/** About what a row's line shows of a purpose before it cuts. */
const PURPOSE_SHOWN = 32

export function phonePurposeSnippet(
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

/** A worker line on a server other than its bot's names it; one on a down server dims. */
export function placeWorkerLine(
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
