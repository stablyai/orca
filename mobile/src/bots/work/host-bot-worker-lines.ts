import type { BotSidebarView } from '../../../../src/shared/bots/sidebar/bot-sidebar-view'
import {
  createBotWorkerStampsLookup,
  getBotWorkerWorktrees
} from '../../../../src/shared/bots/workspaces/bot-homes'
import type { WorkspaceLineage } from '../../../../src/shared/worktree/lineage-types'
import { workspaceKeyOfRow } from '../../../../src/shared/workspace/identity/workspace-scope'
import type {
  WorkspaceBotOwner,
  Worktree as HostWorktree
} from '../../../../src/shared/worktree/types'
import type {
  WorkspaceListItem,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import { isWorktreeActive } from '../../worktree/workspace-list/workspace-row-filtering'
import {
  botOthersWorkScope,
  botStatusWorkers,
  type BotOthersWork
} from '../../../../src/shared/bots/sharing/bot-others-work'
import {
  getWorktreeDotStatus,
  getWorktreeStatus
} from '../../worktree/workspace-list/workspace-list-ordering'
import {
  countLiveBotWorkspaces,
  type BotWorkspaceLiveCounts
} from '../../../../src/shared/bots/sidebar/bot-sidebar-workspaces'
import { FINISHED_LINE_STATUSES } from '../../../../src/shared/bots/sidebar/bot-sidebar-tree'
import { botLineLanes, lanesNeedingYouFirst } from '../../../../src/shared/bots/work/bot-line-lanes'
import { asHostWorktree } from '../../worktree/catalog/host-worktree-from-row'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import {
  getMobileWorkspaceLineageChildren,
  type MobileLineageStores
} from '../../worktree/agent-lineage/mobile-workspace-lineage'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../../src/shared/worktree/host-qualified-identity'

/** The list's nesting as the phone's resolver places it over every listed store, keyed by host
 * identity: the same parents its project list draws, so each bot branch reads them. */
export type HostBotLineage = {
  childrenByParentIdentity: ReadonlyMap<string, readonly HostWorktree[]>
  rowByIdentity: ReadonlyMap<string, Worktree>
  stampsFor: ReturnType<typeof createBotWorkerStampsLookup>
  installationIdByHost: ReadonlyMap<ExecutionHostId, string | undefined>
  hostOf: (row: Worktree) => ExecutionHostId
}

/** Resolved once over every listed store, and only when first read: a host listing no bot never asks.
 * A host's own folder records place its rows that do not report their folder parent themselves. */
export function lazyHostBotLineage(
  rows: readonly Worktree[],
  stores: MobileLineageStores | undefined,
  hostOf: (row: Worktree) => ExecutionHostId,
  folderRecordsByHost: ReadonlyMap<ExecutionHostId, Readonly<Record<string, WorkspaceLineage>>>,
  botCount: number
): () => HostBotLineage {
  let lineage: HostBotLineage | undefined
  return () =>
    (lineage ??= resolveHostBotLineage(rows, stores, hostOf, folderRecordsByHost, botCount))
}

function resolveHostBotLineage(
  rows: readonly Worktree[],
  stores: MobileLineageStores | undefined,
  hostOf: (row: Worktree) => ExecutionHostId,
  folderRecordsByHost: ReadonlyMap<ExecutionHostId, Readonly<Record<string, WorkspaceLineage>>>,
  botCount: number
): HostBotLineage {
  const identity = (row: Worktree) => composeWorktreeHostIdentity(hostOf(row), row.worktreeId)
  const recordOf = (row: Worktree) =>
    folderRecordsByHost.get(hostOf(row))?.[workspaceKeyOfRow(row.worktreeId)]
  const rowByRowIdentity = new Map(rows.map((row) => [getWorktreeRowIdentity(row), row]))
  const childrenByParentIdentity = new Map<string, HostWorktree[]>()
  for (const [parentRowIdentity, children] of getMobileWorkspaceLineageChildren(
    rows,
    stores,
    [],
    recordOf
  )) {
    const parent = rowByRowIdentity.get(parentRowIdentity)
    if (!parent) {
      continue
    }
    childrenByParentIdentity.set(
      identity(parent),
      children.map((child) => asHostWorktree(child, hostOf(child)))
    )
  }
  const stampedRows = rows.flatMap((row) =>
    row.botOwner && !row.botOwner.released ? [asHostWorktree(row, hostOf(row))] : []
  )
  const installationIdByHost = new Map<ExecutionHostId, string | undefined>()
  if (stores) {
    installationIdByHost.set(LOCAL_EXECUTION_HOST_ID, stores.ownInstallationId)
    for (const server of stores.servers) {
      installationIdByHost.set(server.hostId, server.installationId)
    }
  }
  return {
    childrenByParentIdentity,
    rowByIdentity: new Map(rows.map((row) => [identity(row), row])),
    stampsFor: createBotWorkerStampsLookup(stampedRows, botCount),
    installationIdByHost,
    hostOf
  }
}

function getMobileBotWorkerWorktrees(
  homeRow: Worktree,
  homeId: string,
  lineage: HostBotLineage,
  botId: string
) {
  const agentHostId = lineage.hostOf(homeRow)
  return getBotWorkerWorktrees(
    { id: homeId, executionHostId: agentHostId },
    lineage.childrenByParentIdentity,
    lineage.stampsFor({
      botId,
      hostId: agentHostId,
      installationId: lineage.installationIdByHost.get(agentHostId)
    })
  )
}

/** The bot's own workers' live counts, as its Bots list row counts them, for a row drawn without
 *  its worker lines (Home). */
export function hostBotWorkerCounts(
  homeRow: Worktree,
  homeId: string,
  lineage: HostBotLineage,
  botId: string,
  /** Other people's work (`botStatusWorkers`), which its status leaves out. */
  others?: BotOthersWork
): BotWorkspaceLiveCounts {
  const agentHostId = lineage.hostOf(homeRow)
  const { childWorktrees } = getMobileBotWorkerWorktrees(homeRow, homeId, lineage, botId)
  const place = (worker: HostWorktree) => ({ id: worker.id, hostId: worker.hostId })
  const scope = botOthersWorkScope(others)
  return countLiveBotWorkspaces(
    botStatusWorkers(childWorktrees, place, agentHostId, scope).flatMap((worker) => {
      const row = lineage.rowByIdentity.get(getWorktreeHostIdentity(worker))
      return row ? [getWorktreeDotStatus(row)] : []
    })
  )
}

/** Whether a row's status lets a finished worker fold: nothing asks, works, failed or is unclear there. */
export function isQuietWorkerRow(row: Worktree): boolean {
  return (
    FINISHED_LINE_STATUSES.has(getWorktreeDotStatus(row)) &&
    !row.agents?.some((agent) => agent.state !== 'done')
  )
}

/** One worker's workspace by its id, and its lines: its own first, then its children's. */
export type HostBotWorkerBranch = {
  id: string
  /** Only whether the bot made it: its chat comes from the host's `workspaceChats`. */
  botOwner: Pick<WorkspaceBotOwner, 'how'> | undefined
  isPinned: boolean
  lines: WorkspaceListItem[]
  /** Its lines' workspaces, `local` meaning the bot's own host, as its chat tree names them. */
  workspaces: { id: string; hostId?: ExecutionHostId; isPinned: boolean }[]
  /** Those whose status is no plain finish, or whose `local` is not the bot's, so a twin's id could match. */
  keptIds: string[]
}

/** A bot's worker lines under its row, each worker followed by its own children. */
export function hostBotWorkerLines(args: {
  listing: { view: BotSidebarView }
  botId: string
  homeId: string
  homeRow: Worktree
  lineage: HostBotLineage
  drawRow: (row: Worktree) => WorkspaceListItem
  paused: boolean
  /** Other people's work (`botStatusWorkers`), which its status leaves out. */
  others?: BotOthersWork
}): {
  /** The bot's own workers, which its fold lists. */
  workers: Worktree[]
  /** Those its status counts: the reader's own work alone. */
  statusWorkers: readonly Worktree[]
  /** Every line, shown or not, which the project list leaves out. */
  allLines: WorkspaceListItem[]
  lines: WorkspaceListItem[]
  /** The shown workers, each with its line and its children's, which a chat lists together. */
  chatBranches: (place: (line: WorkspaceListItem) => WorkspaceListItem) => HostBotWorkerBranch[]
} {
  const { listing, lineage } = args
  const { rowByIdentity, hostOf } = lineage
  const { childWorktrees, lineageChildrenByParentIdentity } = getMobileBotWorkerWorktrees(
    args.homeRow,
    args.homeId,
    lineage,
    args.botId
  )
  // The phone keeps an older host's lineage loops; a line is drawn once.
  const seen = new Set<string>()
  const pushLine = (worktree: HostWorktree, depth: number, lines: WorkspaceListItem[]) => {
    const identity = getWorktreeHostIdentity(worktree)
    const row = rowByIdentity.get(identity)
    if (seen.has(identity) || !row) {
      return
    }
    seen.add(identity)
    const drawn = args.drawRow(row)
    lines.push({
      row: drawn.row,
      view: {
        ...drawn.view,
        botWorkspace: true,
        showProjectName: true,
        lineageDepth: 0,
        lineageChildCount: 0,
        projectGroupDepth: depth,
        ...(args.paused ? { dimmed: true } : {})
      }
    })
  }
  // A worker's line, then every workspace under it at one level, those waiting on the owner first.
  const addLines = (worktree: HostWorktree, depth: number, lines: WorkspaceListItem[]) => {
    pushLine(worktree, depth, lines)
    const lanes = botLineLanes(
      worktree,
      (line) => lineageChildrenByParentIdentity.get(getWorktreeHostIdentity(line)) ?? [],
      getWorktreeHostIdentity
    )
    const needsYou = (line: HostWorktree) => {
      const row = rowByIdentity.get(getWorktreeHostIdentity(line))
      return row !== undefined && getWorktreeStatus(row) === 'permission'
    }
    for (const lane of lanesNeedingYouFirst(lanes, needsYou)) {
      pushLine(lane, depth + 1, lines)
    }
    return lines
  }
  const byRoot = childWorktrees.map((worktree) => ({
    root: rowByIdentity.get(getWorktreeHostIdentity(worktree)),
    lines: addLines(worktree, 1, [])
  }))
  // Hide sleeping workers drops a sleeping worker with its children, as the projects' Hide sleeping
  // does, but never the open line's branch (the drawn row's isActive is the host's or this phone's pick).
  const shown = byRoot.filter(
    ({ root, lines }) =>
      !listing.view.hideSleepingWorkers ||
      !root ||
      isWorktreeActive(root) ||
      lines.some((line) => line.row.isActive)
  )
  const workers = byRoot.flatMap(({ root }) => root ?? [])
  return {
    workers,
    statusWorkers: botStatusWorkers(
      workers,
      (worker) => ({ id: worker.worktreeId, hostId: hostOf(worker) }),
      hostOf(args.homeRow),
      botOthersWorkScope(args.others)
    ),
    allLines: byRoot.flatMap(({ lines }) => lines),
    lines: shown.flatMap(({ lines }) => lines),
    chatBranches: (place) =>
      shown.flatMap(({ root, lines }) => {
        if (!root) {
          return []
        }
        const botOwner = root.botOwner && { how: root.botOwner.how }
        return {
          id: root.worktreeId,
          botOwner,
          isPinned: root.isPinned,
          lines: lines.map(place),
          workspaces: lines.map(({ row }) => ({
            id: row.worktreeId,
            isPinned: row.isPinned,
            ...(hostOf(row) === hostOf(args.homeRow) ? {} : { hostId: hostOf(row) })
          })),
          keptIds: lines.flatMap(({ row }) =>
            isQuietWorkerRow(row) &&
            (hostOf(row) !== LOCAL_EXECUTION_HOST_ID || hostOf(args.homeRow) === hostOf(row))
              ? []
              : row.worktreeId
          )
        }
      })
  }
}
