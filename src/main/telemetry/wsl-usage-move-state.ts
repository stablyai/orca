// What the WSL move left behind on this install, for the gates that retire the mover: counts and
// states only, from in-memory rows and orchestrator records, the cached journal scan, saved host
// catalogs, and one capped record read. No registry read, no host call, no distro wake.
import type { Store } from '../persistence/loading-store/store'
import type { StorePartsPick } from '../persistence/loading-store/store-parts'
import { getPersistedWorktreeOwnerId } from '../persistence/restoring-sessions/session-worktree-ownership'
import { isLocalWslMoveRow } from '../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { scanWslMoveCutovers } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import { readWslMovedChatRecordFile } from '../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record'
import { lastWslMovedRowPurgeOutcome } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-moved-row-purge-outcome'
import {
  wslMovedRowPurgeVerdicts,
  type WslMovedRowPurgeVerdict
} from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-moved-row-purge'
import {
  wslMovedRowPurgeDistroState,
  wslMovedRowPurgeHosts
} from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-moved-row-purge-pass'
import type { WslMoveOrchestratorRecord } from '../../shared/wsl-move/wsl-move-orchestrator-types'
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveCutoverScope,
  type WslMoveCutover
} from '../../shared/wsl-move/wsl-move-cutover'
import { isDrivePath } from '../../shared/file-access/host-browse-paths'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import { splitWorktreeId } from '../../shared/worktree/id'
import {
  bucketWslUsageCount,
  type WslUsageSnapshotProps
} from '../../shared/telemetry/schemas/telemetry-wsl-usage-event-schemas'

export type WslUsageMoveState = Pick<
  WslUsageSnapshotProps,
  | 'moved_rows_retained'
  | 'moved_rows_retained_grace'
  | 'moved_rows_retained_folder'
  | 'moved_rows_retained_mapped_drive'
  | 'moved_rows_retained_no_guid'
  | 'moved_rows_retained_no_fresh_answer'
  | 'moved_rows_retained_other'
  | 'moved_rows_retained_eligible'
  | 'move_journal_readable'
  | 'move_journals_precommit'
  | 'move_journals_committed_unretained'
  | 'moved_drive_workspaces_with_tabs'
  | 'moved_chat_record'
  | 'moved_row_purge'
>

type Reason = 'grace' | 'folder' | 'mapped_drive' | 'no_guid' | 'no_fresh_answer' | 'eligible'
const REPORTED: ReadonlySet<WslMovedRowPurgeVerdict> = new Set<Reason>([
  'grace',
  'folder',
  'mapped_drive',
  'no_guid',
  'no_fresh_answer',
  'eligible'
])
const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

export async function gatherWslUsageMoveState(
  store: Pick<Store, 'getRepos' | 'getFolderWorkspaces'> &
    StorePartsPick<{ hostRepoCatalogSnapshots: 'getHostRepoCatalogSnapshots' }>,
  userDataPath: string,
  /** The running orchestrator's records; [] before it loaded them, so no distro reads unsettled. */
  orchestratorRecords: readonly WslMoveOrchestratorRecord[],
  now: number = Date.now()
): Promise<WslUsageMoveState> {
  const repos = store.getRepos()
  const folderWorkspaces = store.getFolderWorkspaces()
  const retained = [...repos, ...folderWorkspaces].filter(
    (row) => row.orcadRetained && isLocalWslMoveRow(row)
  ).length
  let cutovers: readonly Readonly<WslMoveCutover>[] | null
  try {
    cutovers = scanWslMoveCutovers(userDataPath)
  } catch {
    cutovers = null
  }
  // A dry run of the planner at any rollout, without the purge's registry check (no distro wake, and cost).
  const verdicts = cutovers
    ? wslMovedRowPurgeVerdicts({
        cutovers,
        repos,
        folderWorkspaces,
        hosts: await wslMovedRowPurgeHosts(userDataPath, store, () => true).catch(() => []),
        ...wslMovedRowPurgeDistroState(orchestratorRecords),
        now
      })
    : null
  const byReason = (reason: WslMovedRowPurgeVerdict | 'other') =>
    bucketWslUsageCount(
      (verdicts ?? []).filter(({ verdict }) =>
        reason === 'other' ? !REPORTED.has(verdict) : verdict === reason
      ).length
    )
  const record = await readWslMovedChatRecordFile(userDataPath)
  const purge = lastWslMovedRowPurgeOutcome()
  const phaseAt = (cutover: Readonly<WslMoveCutover>) =>
    WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase)
  return {
    moved_rows_retained: bucketWslUsageCount(retained),
    ...(verdicts
      ? {
          moved_rows_retained_grace: byReason('grace'),
          moved_rows_retained_folder: byReason('folder'),
          moved_rows_retained_mapped_drive: byReason('mapped_drive'),
          moved_rows_retained_no_guid: byReason('no_guid'),
          moved_rows_retained_no_fresh_answer: byReason('no_fresh_answer'),
          moved_rows_retained_other: byReason('other'),
          moved_rows_retained_eligible: byReason('eligible')
        }
      : {}),
    move_journal_readable: cutovers !== null,
    ...(cutovers
      ? {
          move_journals_precommit: bucketWslUsageCount(
            cutovers.filter((cutover) => phaseAt(cutover) < COMMITTED_FROM).length
          ),
          move_journals_committed_unretained: bucketWslUsageCount(
            cutovers.filter(
              (cutover) => phaseAt(cutover) >= COMMITTED_FROM && cutover.phase !== 'retained'
            ).length
          ),
          moved_drive_workspaces_with_tabs: bucketWslUsageCount(
            driveWorkspacesWithTabs(
              cutovers.filter((cutover) => phaseAt(cutover) >= COMMITTED_FROM)
            )
          )
        }
      : {}),
    moved_chat_record: 'failure' in record ? record.failure : record.absent ? 'missing' : 'ok',
    ...(purge ? { moved_row_purge: purge } : {})
  }
}

/** Workspaces a committed move sent to the host under their `C:` path, which the host never lists. */
function driveWorkspacesWithTabs(cutovers: readonly Readonly<WslMoveCutover>[]): number {
  const found = new Set<string>()
  for (const cutover of cutovers) {
    const { payload } = cutover.manifest
    const session = payload.dormantState?.workspaceSession
    // A folder project never showed such a workspace.
    const folderRepoIds = new Set(payload.repositories.filter(isFolderRepo).map(({ id }) => id))
    const repoIds = new Set(
      wslMoveCutoverScope(cutover).repoIds.filter((id) => !folderRepoIds.has(id))
    )
    for (const tabsByWorktree of [
      session?.tabsByWorktree,
      session?.openFilesByWorktree,
      session?.browserTabsByWorktree
    ]) {
      for (const [key, tabs] of Object.entries(tabsByWorktree ?? {})) {
        const worktreeId = getPersistedWorktreeOwnerId(key)
        const worktree = worktreeId ? splitWorktreeId(worktreeId) : null
        if (
          tabs.length > 0 &&
          worktreeId &&
          worktree &&
          repoIds.has(worktree.repoId) &&
          isDrivePath(worktree.worktreePath)
        ) {
          found.add(worktreeId)
        }
      }
    }
  }
  return found.size
}
