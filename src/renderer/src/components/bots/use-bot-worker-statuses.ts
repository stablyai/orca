import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
// The live statuses of a bot's worker workspaces, for its fold's counts and its row line alike.
import { useCallback, useMemo } from 'react'
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { selectLiveAgentStatusEntriesForWorktree } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
import { isWorktreeHostDisconnected } from '@/lib/workspace/ownership/worktree-host-disconnected'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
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
} from '../../../../shared/bots/bot-homes'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktree } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { botWorkerWorkspaceStatus } from '../../../../shared/bots/bot-sidebar-workspaces'
import {
  botLineLive,
  EMPTY_LINE_LIVE,
  type BotLineLive
} from '../../../../shared/bots/bot-sidebar-chat-groups'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { lineageStoreKeyOfRow } from '../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import type { Worktree } from '../../../../shared/worktree/types'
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

// Read both fields even without a bot so an inactive row releases the previous catalog.
const stampFields = ['worktreesByRepo', 'folderWorkspaces'] as const

export function useStampedBotWorktrees(enabled: boolean): readonly Worktree[] {
  return useAppStoreFields(stampFields, (state) =>
    enabled ? selectStampedBotWorktrees(state) : EMPTY_STAMPED_ROWS
  )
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

export function selectBotStoreInstallationId(
  state: AppState,
  statuses: RuntimeStatuses,
  hostId: ExecutionHostId
): string | undefined {
  const storeKey = lineageStoreKeyOfRow({ id: '', hostId })
  return storeKey !== undefined
    ? selectLineageStoreInstallationId(state, statuses, storeKey)
    : undefined
}

/** The bot's worker workspaces, as its sidebar lists them: home lineage plus stamped rows. */
export function useBotWorkerWorkspaces(
  bot: BotRef | null,
  home: FolderWorkspace
): ReturnType<typeof getBotWorkerWorktrees> {
  const childrenByParent = useAppStoreWithHostStatuses(selectSidebarChildrenByParentIdentity)
  const installationId = useAppStoreWithHostStatuses((s, statuses) =>
    bot ? selectBotStoreInstallationId(s, statuses, bot.hostId) : undefined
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
    () => getBotWorkerWorktrees(home, childrenByParent, owner ? { rows, owner } : undefined),
    [home, childrenByParent, rows, owner]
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

/** Worker workspaces' statuses as bot surfaces count them (`botWorkerWorkspaceStatus`). */
export function useBotWorkerWorkspaceStatuses(
  workspaceIds: readonly string[]
): Map<string, WorktreeStatus> {
  const statusById = useWorktreeActivityStatuses(workspaceIds)
  // Joined ids keep the selector's result stable between unrelated store writes.
  const selectAsking = useCallback(
    (state: AppState) =>
      workspaceIds
        .filter((id) =>
          selectLiveAgentStatusEntriesForWorktree(state, id).some(
            (entry) => entry.state === 'blocked' || entry.state === 'waiting'
          )
        )
        .join('\n'),
    [workspaceIds]
  )
  const askingIds = useAppStore(selectAsking)
  return useMemo(() => {
    const asking = new Set(askingIds ? askingIds.split('\n') : [])
    return new Map(
      [...statusById].map(([id, status]) => [id, botWorkerWorkspaceStatus(status, asking.has(id))])
    )
  }, [statusById, askingIds])
}

/** Each workspace's status; a line whose own server is down shows no live work, whatever its bot's server does. */
export function useLiveWorkspaceStatuses(
  workspaceIds: readonly string[]
): ReadonlyMap<string, WorktreeStatus> {
  const statusById = useBotWorkerWorkspaceStatuses(workspaceIds)
  const downIds = useAppStoreWithHostStatuses((s, statuses) =>
    workspaceIds.filter((id) => isWorktreeHostDisconnected(s, statuses, id)).join('\n')
  )
  return useMemo(() => {
    const down = new Set(downIds ? downIds.split('\n') : [])
    return new Map([...statusById].filter(([id]) => !down.has(id)))
  }, [statusById, downIds])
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
