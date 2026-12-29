import { useAppStoreWithHostStatusesWhen } from '@/store/slices/runtime-status/views/use-runtime-status-view'
// The live statuses of a bot's worker workspaces, for its fold's counts and its row line alike.
import { useMemo } from 'react'
import {
  selectWorktreeActivityStatus,
  type WorktreeActivityInputs
} from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import {
  createDisconnectedWorkspacesSelector,
  NO_DISCONNECTED_WORKSPACES
} from '@/lib/workspace/ownership/worktree-host-disconnected'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectLineageStoreInstallationId,
  selectSidebarChildrenByParentIdentity
} from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  createBotWorkerStampsLookup,
  getBotWorkerWorktrees,
  type BotOwnerMatchTarget,
  type BotWorkerStampedInput
} from '../../../../../shared/bots/workspaces/bot-homes'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { botWorkerWorkspaceStatus } from '../../../../../shared/bots/sidebar/bot-sidebar-workspaces'
import {
  botLineLive,
  EMPTY_LINE_LIVE,
  type BotLineLive
} from '../../../../../shared/bots/sidebar/bot-sidebar-chat-groups'
import type { WorktreeStatus } from '../../../../../shared/worktree/row-display/worktree-status-rollup'
import { lineageStoreKeyOfRow } from '../../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useBotStatusWorkers } from '@/lib/bot-own-work'
import type { BotRef } from '@/lib/bot-hosts'

const EMPTY_STAMPED_ROWS: readonly Worktree[] = []

let cachedStamped: {
  byRepo: Record<string, Worktree[]>
  folders: readonly FolderWorkspace[]
  rows: readonly Worktree[]
} | null = null

/** All worktree and folder rows carrying a live durable `botOwner` stamp, cached per store snapshot. */
export function selectStampedBotWorktrees(
  state: Pick<AppState, 'worktreesByRepo' | 'folderWorkspaces'>
): readonly Worktree[] {
  const byRepo = selectWorktreesByRepo(state)
  const folders = selectFolderWorkspaces(state)
  if (cachedStamped?.byRepo === byRepo && cachedStamped.folders === folders) {
    return cachedStamped.rows
  }
  const next = [
    ...getIndexedAllWorktrees(byRepo).filter((worktree) =>
      Boolean(worktree.botOwner && !worktree.botOwner.released)
    ),
    ...folders.flatMap((folder) =>
      folder.botOwner && !folder.botOwner.released ? [getFolderWorkspaceWorktree(folder)] : []
    )
  ]
  const prev = cachedStamped?.rows
  const rows =
    next.length === 0
      ? EMPTY_STAMPED_ROWS
      : prev?.length === next.length && next.every((row, i) => row === prev[i])
        ? prev
        : next
  cachedStamped = { byRepo, folders, rows }
  return rows
}

const stampFields = ['worktreesByRepo', 'folderWorkspaces'] as const

export function useStampedBotWorktrees(enabled: boolean): readonly Worktree[] {
  return useAppStoreFieldsWhen(enabled, stampFields, selectStampedBotWorktrees, EMPTY_STAMPED_ROWS)
}

const stampsByRows = new WeakMap<
  readonly Worktree[],
  ReturnType<typeof createBotWorkerStampsLookup>
>()

export function workerStampsFor(
  rows: readonly Worktree[],
  owner: BotOwnerMatchTarget
): BotWorkerStampedInput {
  if (rows.length === 0) {
    return { rows, owner }
  }
  let select = stampsByRows.get(rows)
  if (!select) {
    select = createBotWorkerStampsLookup(rows)
    stampsByRows.set(rows, select)
  }
  return select(owner)
}

const installationFields = [
  'runtimeStatusByEnvironmentId',
  'ownLineageInstallationId',
  'removedRuntimeEnvironmentIds'
] as const
type StoreIdentityInputs = Pick<
  AppState,
  'ownLineageInstallationId' | 'removedRuntimeEnvironmentIds'
>
export type BotStoreInstallations = ReadonlyMap<ExecutionHostId, string>
const NO_INSTALLATIONS: BotStoreInstallations = new Map()

export function selectBotStoreInstallationId(
  state: StoreIdentityInputs,
  statuses: RuntimeStatuses,
  hostId: ExecutionHostId
): string | undefined {
  const storeKey = lineageStoreKeyOfRow({ id: '', hostId })
  return storeKey !== undefined
    ? selectLineageStoreInstallationId(state, statuses, storeKey)
    : undefined
}

const lineageFields = [
  ...installationFields,
  'worktreesByRepo',
  'worktreeLineageById',
  'crossStoreLineageByStoreKey',
  'workspaceLineageByChildKey',
  'pendingSidebarParents',
  'folderWorkspaces'
] as const

const NO_CHILDREN: ReadonlyMap<string, readonly Worktree[]> = new Map()

export function useBotLineageChildren(enabled: boolean): ReadonlyMap<string, readonly Worktree[]> {
  return useAppStoreFieldsWhen(
    enabled,
    lineageFields,
    (s) => selectSidebarChildrenByParentIdentity(s, s.runtimeStatusByEnvironmentId),
    NO_CHILDREN
  )
}

export function selectBotStoreInstallations(
  state: StoreIdentityInputs,
  statuses: RuntimeStatuses,
  hosts: ReadonlySet<ExecutionHostId>
): BotStoreInstallations {
  const installations = new Map<ExecutionHostId, string>()
  for (const hostId of hosts) {
    const id = selectBotStoreInstallationId(state, statuses, hostId)
    if (id) {
      installations.set(hostId, id)
    }
  }
  return installations
}

export function useBotStoreInstallations<T>(
  rows: readonly T[],
  hostOf: (row: T) => ExecutionHostId | undefined
): BotStoreInstallations {
  const hosts = useMemo(() => {
    const ids = new Set<ExecutionHostId>()
    for (const row of rows) {
      const id = hostOf(row)
      if (id) {
        ids.add(id)
      }
    }
    return ids
  }, [rows, hostOf])
  return useAppStoreFieldsWhen(
    hosts.size > 0,
    installationFields,
    useShallow((state) =>
      selectBotStoreInstallations(state, state.runtimeStatusByEnvironmentId, hosts)
    ),
    NO_INSTALLATIONS
  )
}

/** The bot's worker workspaces, as its sidebar lists them: home lineage plus stamped rows. */
export function useBotWorkerWorkspaces(
  bot: BotRef | null,
  home: FolderWorkspace,
  linkedRoots?: readonly Worktree[]
): ReturnType<typeof getBotWorkerWorktrees> {
  const [childrenByParent, installationId] = useAppStoreFields(
    lineageFields,
    useShallow(
      (s) =>
        [
          selectSidebarChildrenByParentIdentity(s, s.runtimeStatusByEnvironmentId),
          bot
            ? selectBotStoreInstallationId(s, s.runtimeStatusByEnvironmentId, bot.hostId)
            : undefined
        ] as const
    )
  )
  const owner = useMemo(
    () => (bot ? { botId: bot.id, hostId: bot.hostId, installationId } : null),
    [bot, installationId]
  )
  const rows = useAppStoreFields(
    stampFields,
    useShallow((s) =>
      owner ? workerStampsFor(selectStampedBotWorktrees(s), owner).rows : EMPTY_STAMPED_ROWS
    )
  )
  return useMemo(
    () =>
      getBotWorkerWorktrees(
        home,
        childrenByParent,
        owner ? { rows, owner, linkedRoots } : undefined
      ),
    [home, childrenByParent, rows, owner, linkedRoots]
  )
}

/** The bot home's worker workspaces whose status its viewer sees: their own work alone
 *  (`useBotStatusWorkers`); the sidebar still lists them all (`useBotWorkerWorkspaces`). */
export function useBotStatusWorkerWorkspaces(
  bot: BotRef | null,
  home: FolderWorkspace
): readonly Worktree[] {
  return useBotStatusWorkers(bot, useBotWorkerWorkspaces(bot, home).childWorktrees)
}

function readWorkerStatus(state: WorktreeActivityInputs, id: string): WorktreeStatus {
  const status = selectWorktreeActivityStatus(state, id)
  const statuses = state.agentStatusByPaneKey
  const agentAsks =
    status === 'permission' &&
    statuses.projection.keys(id).some((key) => {
      const current = statuses.get(key)?.state
      return current === 'blocked' || current === 'waiting'
    })
  return botWorkerWorkspaceStatus(status, agentAsks)
}

/** Worker workspaces' statuses as bot surfaces count them. */
export function useBotWorkerWorkspaceStatuses(
  workspaceIds: readonly string[]
): Map<string, WorktreeStatus> {
  return useWorktreeActivityStatuses(workspaceIds, readWorkerStatus)
}

/** Each workspace's status; a line whose own server is down shows no live work, whatever its bot's server does. */
export function useLiveWorkspaceStatuses(
  workspaceIds: readonly string[]
): ReadonlyMap<string, WorktreeStatus> {
  const statusById = useBotWorkerWorkspaceStatuses(workspaceIds)
  const selectDown = useMemo(
    () => createDisconnectedWorkspacesSelector(workspaceIds),
    [workspaceIds]
  )
  const down = useAppStoreWithHostStatusesWhen(
    workspaceIds.length > 0,
    selectDown,
    NO_DISCONNECTED_WORKSPACES
  )
  return useMemo(
    () => (down.size === 0 ? statusById : new Map([...statusById].filter(([id]) => !down.has(id)))),
    [statusById, down]
  )
}

/** The viewer's live lines (`botLineLive`), the same Map until which lines are live, or how, changes. */
export function useBotLineLive(statuses: ReadonlyMap<string, WorktreeStatus>): BotLineLive {
  // JSON keeps any id whole: worktree ids hold paths, which may hold any character.
  const key = useMemo(
    () =>
      JSON.stringify([...botLineLive(statuses)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    [statuses]
  )
  return useMemo(() => {
    const entries: [string, 0 | 1][] = JSON.parse(key)
    return entries.length === 0 ? EMPTY_LINE_LIVE : new Map(entries)
  }, [key])
}
