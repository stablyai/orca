import type { AppState } from '../../types'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { DiffCommentOwner } from './diff-comment-owner'
import { findDetectedCopyRows, findListedCopyRows } from './worktree-diff-comments-selector'

/** Writes one copy's notes to its rows in both catalogs, so showing or hiding the checkout keeps them. */
export function replaceCopyNotes(
  state: AppState,
  owner: Extract<DiffCommentOwner, { kind: 'worktree' }>,
  diffComments: DiffComment[] | undefined,
  accepts: (row: Worktree) => boolean = () => true
): Partial<AppState> {
  const repoId = getRepoIdFromWorktreeId(owner.worktreeId)
  const rows = [findListedCopyRows, findDetectedCopyRows].flatMap((find) =>
    find(state, owner.worktreeId, owner.authority)
  )
  const targets = new Set(rows.filter(accepts))
  const withNotes = <Row extends Worktree>(rows: readonly Row[] = []): Row[] | null =>
    rows.some((row) => targets.has(row))
      ? rows.map((row) => (targets.has(row) ? { ...row, diffComments } : row))
      : null
  const listed = selectWorktreesByRepo(state)
  const detected = selectDetectedWorktreesByRepo(state)
  const listing = detected[repoId]
  const listedRows = withNotes(listed[repoId])
  const detectedRows = withNotes(listing?.worktrees)
  // Returning the state itself when no row is left keeps `set` from notifying.
  return listedRows || detectedRows
    ? {
        ...(listedRows && {
          worktreesByRepo: replaceRecordEntries(listed, [[repoId, listedRows]])
        }),
        ...(detectedRows && {
          detectedWorktreesByRepo: replaceRecordEntries(detected, [
            [repoId, { ...listing, worktrees: detectedRows }]
          ])
        })
      }
    : state
}
