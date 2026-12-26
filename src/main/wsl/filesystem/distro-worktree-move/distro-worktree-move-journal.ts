/**
 * The journal of a worktree moving out of a distro: `distro-worktree-moves/<id>.json` beside the
 * profile, written before anything changes. Its own directory, so an older build ignores it.
 *
 * - `prepared`: Git may be anywhere between the two folders; distro-worktree-move-git.ts sorts it out.
 * - `checked-out`: the new folder holds the branch and all files; from here only forward.
 * - `profile-rewritten`: the profile names the new folder; other stores follow, again only forward.
 */
import { isPlainRecord } from '../../../../shared/validation/plain-record'
import { createMigrationJournalDirectory } from '../../../persistence/migrating-orcad-catalog/cutover-journals/migration-journal-directory'

const PHASES = ['prepared', 'checked-out', 'profile-rewritten'] as const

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
  /** The new folder as the distro names it. */
  targetInDistro: string
  /** The project's other worktrees in the distro; saved state keeps naming them where they are. */
  stayed: string[]
  /** Ignored files that exist only in the old folder: names, never contents. */
  onlyInOldFolder: { names: string[]; total: number }
  /** `refs/heads/…`; null when the worktree had a detached HEAD. */
  branch: string | null
  /** What the old folder has checked out, before and after. */
  commit: string
  phase: (typeof PHASES)[number]
  /** Old → new ids, from the re-key of the profile; empty before it. */
  worktreeIds: [string, string][]
  /** Stores outside the profile that already follow. */
  rewrittenStores: string[]
  createdAt: string
}

const changeListeners = new Set<(userDataPath: string) => void>()

/** Runs after every durable write or removal; returns the unsubscribe. */
export function onDistroWorktreeMoveJournalChange(
  listener: (userDataPath: string) => void
): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

const journals = createMigrationJournalDirectory({
  directoryName: 'distro-worktree-moves',
  maxFileBytes: 1024 * 1024,
  parse: parseMove,
  unreadable: (detail) => new Error(`The worktree move journal cannot be read: ${detail}`),
  onChange: (userDataPath) => changeListeners.forEach((listener) => listener(userDataPath))
})

export const listDistroWorktreeMoves = journals.list
/** True when the journal can't be read: the startup pass then says so. */
export function mayHaveDistroWorktreeMoves(userDataPath: string, profileId: string): boolean {
  try {
    return journals.list(userDataPath).some((move) => move.profileId === profileId)
  } catch {
    return true
  }
}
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
    !isText(value.targetInDistro) ||
    !isTextList(value.stayed) ||
    !isPlainRecord(value.onlyInOldFolder) ||
    !isTextList(value.onlyInOldFolder.names) ||
    typeof value.onlyInOldFolder.total !== 'number' ||
    !isPairList(value.worktreeIds) ||
    !isTextList(value.rewrittenStores) ||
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
    targetInDistro: value.targetInDistro,
    stayed: value.stayed,
    onlyInOldFolder: { names: value.onlyInOldFolder.names, total: value.onlyInOldFolder.total },
    branch: value.branch,
    commit: value.commit,
    phase,
    worktreeIds: value.worktreeIds,
    rewrittenStores: value.rewrittenStores,
    createdAt: value.createdAt
  }
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0

const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isText)

const isPairList = (value: unknown): value is [string, string][] =>
  Array.isArray(value) && value.every((pair) => isTextList(pair) && pair.length === 2)
