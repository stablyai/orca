import type { BotSidebarWorkspaceLike } from '../../../src/shared/bots/bot-sidebar-chat-groups'
import { getBotWorkerWorktrees } from '../../../src/shared/bots/bot-homes'
import type { BotSidebarView } from '../../../src/shared/bots/bot-sidebar-view'
import { getFolderWorkspaceChildWorktrees } from '../../../src/shared/folder-workspace-child-worktrees'
import type { WorkspaceLineage } from '../../../src/shared/worktree/lineage-types'
import { workspaceKeyOfRow } from '../../../src/shared/workspace/identity/workspace-scope'
import type { Worktree as HostWorktree } from '../../../src/shared/worktree/types'
import type { WorkspaceListItem, Worktree } from '../worktree/workspace-list/workspace-list-types'
import { isWorktreeActive } from '../worktree/workspace-list/workspace-row-filtering'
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

/** One worker's workspace by its id, and its lines: its own first, then its children's. */
export type HostBotWorkerBranch = BotSidebarWorkspaceLike & { lines: WorkspaceListItem[] }

/** A bot's worker lines under its row, each worker followed by its own children. */
export function hostBotWorkerLines(args: {
  listing: { view: BotSidebarView; installationId?: string }
  bot: { id: string; folderWorkspaceId: string }
  homeRow: Worktree
  lineage: HostBotLineage
  drawRow: (row: Worktree) => WorkspaceListItem
  paused: boolean
  linkedRoots?: readonly HostWorktree[]
  /** Other people's work (`botStatusWorkers`), which its status leaves out. */
  others?: BotOthersWork
}): {
  /** The bot's own workers, which its fold lists. */
  workers: Worktree[]
  /** Those its status counts: the reader's own work alone. */
  statusWorkers: readonly Worktree[]
  allLines: WorkspaceListItem[]
  projectHiddenLines: WorkspaceListItem[]
  lines: WorkspaceListItem[]
  /** The shown workers, each with its line and its children's, which a chat lists together. */
  chatBranches: (place: (line: WorkspaceListItem) => WorkspaceListItem) => HostBotWorkerBranch[]
} {
  const { listing, lineage } = args
  const { rowByIdentity, hostOf } = lineage
  const hostId = hostOf(args.homeRow)
  const { childWorktrees, lineageChildrenByParentIdentity } = getBotWorkerWorktrees(
    { id: args.bot.folderWorkspaceId, connectionId: null, executionHostId: hostId },
    lineage.childrenByParentIdentity,
    args.linkedRoots?.length
      ? {
          linkedRoots: args.linkedRoots,
          rows: [],
          owner: { botId: args.bot.id, hostId, installationId: listing.installationId }
        }
      : undefined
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
  const linkedRootIds = new Set(args.linkedRoots?.map(getWorktreeHostIdentity))
  const byRoot = childWorktrees.map((worktree) => ({
    root: rowByIdentity.get(getWorktreeHostIdentity(worktree)),
    linked: linkedRootIds.has(getWorktreeHostIdentity(worktree)),
    lines: addLines(worktree, 1, [])
  }))
  // Hide sleeping workers drops a sleeping worker with its children, as the projects' Hide sleeping
  // does, but never the open line's branch (the drawn row's isActive is the host's or this phone's pick).
  const shown = byRoot.filter(
    ({ root, lines, linked }) =>
      linked ||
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
    projectHiddenLines: byRoot.flatMap(({ lines, linked }) => (linked ? [] : lines)),
    lines: shown.flatMap(({ lines }) => lines),
    branches: shown.flatMap(({ root, lines }) =>
      root
        ? [
            {
              id: root.worktreeId,
              hostId: hostOf(root),
              instanceId: root.worktreeInstanceId,
              botOwner: root.botOwner,
              lines
            }
          ]
        : []
    )
  }
}
