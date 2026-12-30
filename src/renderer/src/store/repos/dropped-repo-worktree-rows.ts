import type { AppState } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getRepoHostIdentity } from '../../../../shared/repository/repo-host-identity'
import { worktreeMatchesHost } from '../slices/worktrees/listing/worktree-host-ownership'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../workspaces/catalog/workspace-record-fields'

type HostedRow = { hostId?: ExecutionHostId; runtimeOwnerEnvironmentId?: string }
type RowState = Pick<
  AppState,
  'worktreesByRepo' | 'detectedWorktreesByRepo' | 'sortEpoch' | 'contestedPrimaryHostBySessionKey'
>

function droppedHostsByRepo(
  previousRepos: readonly Repo[],
  nextRepos: readonly Repo[]
): Map<string, ExecutionHostId[]> {
  const nextIdentities = new Set(nextRepos.map(getRepoHostIdentity))
  const dropped = new Map<string, ExecutionHostId[]>()
  for (const repo of previousRepos) {
    if (!nextIdentities.has(getRepoHostIdentity(repo))) {
      dropped.set(repo.id, [...(dropped.get(repo.id) ?? []), getRepoExecutionHostId(repo)])
    }
  }
  return dropped
}

function dropHostRows<T extends HostedRow>(
  rowsByRepo: Record<string, T[]>,
  dropped: ReadonlyMap<string, readonly ExecutionHostId[]>,
  survivingRepoIds: ReadonlySet<string>
): Record<string, T[]> {
  let next: Record<string, T[]> | null = null
  for (const [repoId, hostIds] of dropped) {
    const rows = rowsByRepo[repoId]
    if (!rows) {
      continue
    }
    // Why: a pre-host row belongs to whichever owner had the id, so it goes only once none is left.
    const unhostedWorktreesMatchHost = !survivingRepoIds.has(repoId)
    const kept = rows.filter(
      (row) =>
        !hostIds.some((hostId) => worktreeMatchesHost(row, hostId, { unhostedWorktreesMatchHost }))
    )
    if (kept.length !== rows.length) {
      next ??= { ...rowsByRepo }
      next[repoId] = kept
    }
  }
  return next ?? rowsByRepo
}

/** Without its rows, a runtime workspace's session would be saved under this computer and purged as stale. */
function pinDroppedRuntimeSessions(
  pins: RowState['contestedPrimaryHostBySessionKey'],
  previousRows: RowState['worktreesByRepo'],
  nextRows: RowState['worktreesByRepo'],
  dropped: ReadonlyMap<string, readonly ExecutionHostId[]>
): RowState['contestedPrimaryHostBySessionKey'] {
  const added: Record<string, ExecutionHostId> = {}
  for (const [repoId, hostIds] of dropped) {
    const runtimeHostIds = hostIds.filter((id) => parseExecutionHostId(id)?.kind === 'runtime')
    const keptIds = new Set(nextRows[repoId]?.map((row) => row.id))
    for (const row of previousRows[repoId] ?? []) {
      const hostId = runtimeHostIds.find((id) =>
        worktreeMatchesHost(row, id, { unhostedWorktreesMatchHost: true })
      )
      if (hostId && !keptIds.has(row.id) && pins[row.id] !== hostId) {
        added[row.id] = hostId
      }
    }
  }
  return Object.keys(added).length > 0 ? { ...pins, ...added } : pins
}

/** Relisted checkouts under new project IDs must not leave orphan rows beside their replacements.
 * Keep tabs and selection so returning registrations can relist into them. */
export function dropWorktreeRowsOfDroppedRepos(
  state: RowState,
  previousRepos: readonly Repo[],
  nextRepos: readonly Repo[]
): RowState {
  const dropped = droppedHostsByRepo(previousRepos, nextRepos)
  if (dropped.size === 0) {
    return state
  }
  const survivingRepoIds = new Set(nextRepos.map((repo) => repo.id))
  const previousWorktrees = selectWorktreesByRepo(state)
  const previousDetected = selectDetectedWorktreesByRepo(state)
  const worktreesByRepo = dropHostRows(previousWorktrees, dropped, survivingRepoIds)
  let detectedWorktreesByRepo = previousDetected
  for (const repoId of dropped.keys()) {
    const detected = detectedWorktreesByRepo[repoId]
    if (!detected) {
      continue
    }
    const worktrees = dropHostRows({ [repoId]: detected.worktrees }, dropped, survivingRepoIds)[
      repoId
    ]
    if (worktrees !== detected.worktrees) {
      if (detectedWorktreesByRepo === previousDetected) {
        detectedWorktreesByRepo = { ...detectedWorktreesByRepo }
      }
      detectedWorktreesByRepo[repoId] = { ...detected, worktrees }
    }
  }
  const changed =
    worktreesByRepo !== previousWorktrees || detectedWorktreesByRepo !== previousDetected
  return {
    worktreesByRepo,
    detectedWorktreesByRepo,
    contestedPrimaryHostBySessionKey: pinDroppedRuntimeSessions(
      state.contestedPrimaryHostBySessionKey,
      previousWorktrees,
      worktreesByRepo,
      dropped
    ),
    sortEpoch: changed ? state.sortEpoch + 1 : state.sortEpoch
  }
}
