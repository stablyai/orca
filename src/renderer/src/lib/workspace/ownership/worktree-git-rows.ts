import type { AppState } from '@/store/types'
import { worktreeCopyOwnerKey } from '@/store/slices/worktrees/metadata/worktree-copy-review-clear'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type { Worktree } from '../../../../../shared/worktree/types'
import { worktreeOwnerMatchesHost } from './workspace-catalog-owner-index'
import { resolveUnstampedRecordHost } from './worktree-operation-catalog-route'
import {
  findIndexedDetectedWorktrees,
  findIndexedWorktreeRows
} from './worktree-runtime-owner-index'

/** Visible and detected listings can describe the same copy. Prefer its visible row. */
export function worktreeGitRows(
  state: Pick<AppState, 'repos' | 'worktreesByRepo' | 'detectedWorktreesByRepo'>,
  worktreeId: string,
  hostId: ExecutionHostId | null
): { row: Worktree | undefined; detectedRow?: Worktree; isTwin: boolean } {
  const visible = findIndexedWorktreeRows(
    selectWorktreesByRepo(state),
    getRepoIdFromWorktreeId(worktreeId),
    worktreeId
  )
  const detected = findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), worktreeId)
  let firstKey: string | undefined
  let matchedKey: string | undefined
  let match: Worktree | undefined
  let detectedRow: Worktree | undefined
  let isTwin = false
  for (const rows of [detected, visible]) {
    for (const row of rows) {
      const owner =
        row.hostId || row.runtimeOwnerEnvironmentId
          ? row
          : { hostId: resolveUnstampedRecordHost(state, row) ?? undefined, repoId: row.repoId }
      const key = worktreeCopyOwnerKey(owner)
      firstKey ??= key
      isTwin ||= firstKey !== key
      if (
        !hostId ||
        ((owner.hostId || row.runtimeOwnerEnvironmentId) && worktreeOwnerMatchesHost(owner, hostId))
      ) {
        if (matchedKey !== undefined && matchedKey !== key) {
          return { row: undefined, isTwin: true }
        }
        matchedKey = key
        match = row
        if (rows === detected) {
          detectedRow = row
        }
      }
    }
  }
  return { row: match, detectedRow, isTwin }
}
