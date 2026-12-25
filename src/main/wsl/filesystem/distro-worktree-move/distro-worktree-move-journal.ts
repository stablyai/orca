/**
 * The journal of a worktree moving out of a distro: `distro-worktree-moves/<id>.json` beside the
 * profile, written before anything changes. Its own directory, so an older build ignores it.
 *
 * - `prepared`: Git may be anywhere between the two folders; distro-worktree-move-git.ts sorts it out.
 * - `checked-out`: the new folder holds the branch and all files; from here only forward.
 */
import { isPlainRecord } from '../../../../shared/validation/plain-record'
import { createMigrationJournalDirectory } from '../../../persistence/migrating-orcad-catalog/cutover-journals/migration-journal-directory'

const PHASES = ['prepared', 'checked-out'] as const

export type DistroWorktreeMove = {
  version: 1
  migrationId: string
  profileId: string
  distro: string
  repoId: string
  /** On the Windows drive, like `entry`. */
  repoPath: string
  /** The old folder's record, `<commonDir>/worktrees/<name>`. */
  entry: string
  /** The old folder as the distro names it. */
  oldPath: string
  targetPath: string
  /** `refs/heads/…`; null when the worktree had a detached HEAD. */
  branch: string | null
  /** What the old folder has checked out, before and after. */
  commit: string
  phase: (typeof PHASES)[number]
  createdAt: string
}

const journals = createMigrationJournalDirectory({
  directoryName: 'distro-worktree-moves',
  maxFileBytes: 1024 * 1024,
  parse: parseMove,
  unreadable: (detail) => new Error(`The worktree move journal cannot be read: ${detail}`)
})

export const listDistroWorktreeMoves = journals.list
export const writeDistroWorktreeMove = journals.write
export const removeDistroWorktreeMove = journals.remove

function parseMove(value: unknown): DistroWorktreeMove {
  const phase = isPlainRecord(value) && PHASES.find((entry) => entry === value.phase)
  if (
    !isPlainRecord(value) ||
    !phase ||
    value.version !== 1 ||
    !isText(value.migrationId) ||
    !isText(value.profileId) ||
    !isText(value.distro) ||
    !isText(value.repoId) ||
    !isText(value.repoPath) ||
    !isText(value.entry) ||
    !isText(value.oldPath) ||
    !isText(value.targetPath) ||
    !(value.branch === null || (isText(value.branch) && value.branch.startsWith('refs/heads/'))) ||
    !isText(value.commit) ||
    !/^[0-9a-f]{40,64}$/.test(value.commit) ||
    !isText(value.createdAt)
  ) {
    throw new Error('distro_worktree_move_malformed')
  }
  return {
    version: 1,
    migrationId: value.migrationId,
    profileId: value.profileId,
    distro: value.distro,
    repoId: value.repoId,
    repoPath: value.repoPath,
    entry: value.entry,
    oldPath: value.oldPath,
    targetPath: value.targetPath,
    branch: value.branch,
    commit: value.commit,
    phase,
    createdAt: value.createdAt
  }
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0
