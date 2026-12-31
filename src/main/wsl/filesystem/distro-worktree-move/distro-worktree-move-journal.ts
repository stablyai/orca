/**
 * The journal of a project's worktrees moving out of a distro together:
 * `distro-worktree-moves/<id>.json` beside the profile, written before anything changes. Its own
 * directory, so an older build ignores it.
 *
 * - `prepared`: Git may be anywhere between the folders; all go on or all go back.
 * - `checked-out`: every new folder holds its branch and files; from here only forward.
 * - `profile-rewritten`: the profile names the new folders and Git for Windows; other stores follow.
 * - `left`: taken back, but not completely in the worktrees listed: kept only to tell the user.
 * - `finished`: kept, because the old folders' records stay in the repo and no longer count.
 */
import { isPlainRecord } from '#shared/validation/plain-record'
import type { MovedFolder } from '#shared/wsl-move/moved-folder-path'
import type { WslDriveUncWorktreeLink } from '#shared/wsl-move/wsl-drive-unc-conversion-types'
import { isWorktreeLinkList } from '../wsl-drive-unc-conversion-journal'
import { createMigrationJournalDirectory } from '../../../persistence/migrating-orcad-catalog/cutover-journals/migration-journal-directory'
import { isNonEmptyString } from '#shared/validation/non-empty-string'

const PHASES = ['prepared', 'checked-out', 'profile-rewritten', 'finished', 'left'] as const

export type MovingDistroWorktree = {
  /** Every repo of the project on this Git folder; saved state may name the worktree by any. */
  repoIds: string[]
  /** On the Windows drive, like `entry`. */
  repoPath: string
  /** The old folder's record, `<commonDir>/worktrees/<name>`. */
  entry: string
  /** The old folder as the distro names it. */
  oldPath: string
  targetPath: string
  /** The new folder as the distro names it. */
  targetInDistro: string
  /** Ignored files that exist only in the old folder: names, never contents. */
  onlyInOldFolder: { names: string[]; total: number }
  /** `refs/heads/…`; null when the worktree had a detached HEAD. */
  branch: string | null
  /** What the old folder has checked out, before and after. */
  commit: string
  /** Orca had saved data for both folders, so each keeps its own. */
  keepsSavedState?: true
  /** In phase `left`: the new folder is still there. */
  hasNewFolder?: true
  /** In phase `left`: only the new folder stayed, with something of the user's. */
  branchIsBack?: true
}

export type DistroWorktreeMove = {
  version: 1
  migrationId: string
  profileId: string
  projectId: string
  distro: string
  worktrees: MovingDistroWorktree[]
  /** The project's other checkouts in the distro; saved state keeps naming them where they are. */
  stayed: string[]
  /** Links of worktrees on the drive, rewritten for Git for Windows once the project is on it. */
  driveLinks?: WslDriveUncWorktreeLink[]
  /** Folder projects and workspaces that go along, from the re-key; absent when there are none. */
  followed?: MovedFolder[]
  /** Whether WSL Git is still to get the line endings of Git for Windows, or couldn't be given them. */
  lineEndings?: 'asked' | 'failed'
  /** With 'failed': the repos without them, when known. */
  lineEndingsNotSetIn?: string[]
  phase: (typeof PHASES)[number]
  /** Old → new ids, from the re-key of the profile; empty before it. */
  worktreeIds: [string, string][]
  /** Stores outside the profile that already follow. */
  rewrittenStores: string[]
  createdAt: string
  /** The user has read what the move left in the old folders. */
  noticeDismissed?: true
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
    return journals.list(userDataPath).some((move) => move.profileId === profileId && !isOver(move))
  } catch {
    return true
  }
}
export const writeDistroWorktreeMove = journals.write
export const removeDistroWorktreeMove = journals.remove

/** No start has anything to do for it. */
const isOver = ({ phase }: DistroWorktreeMove): boolean => phase === 'finished' || phase === 'left'

/** Git and the profile are done with it: it holds no folder and no project any more. */
export const isDistroWorktreeMoveSettled = (move: DistroWorktreeMove): boolean =>
  move.phase === 'profile-rewritten' || isOver(move)

function parseMove(value: unknown): DistroWorktreeMove {
  const phase = isPlainRecord(value) && PHASES.find((entry) => entry === value.phase)
  if (
    !isPlainRecord(value) ||
    !phase ||
    value.version !== 1 ||
    !isNonEmptyString(value.migrationId) ||
    !isNonEmptyString(value.profileId) ||
    !isNonEmptyString(value.projectId) ||
    !isNonEmptyString(value.distro) ||
    !Array.isArray(value.worktrees) ||
    !isTextList(value.stayed) ||
    !(value.driveLinks === undefined || isWorktreeLinkList(value.driveLinks)) ||
    !(value.followed === undefined || Array.isArray(value.followed)) ||
    !isPairList(value.worktreeIds) ||
    !isTextList(value.rewrittenStores) ||
    !isNonEmptyString(value.createdAt)
  ) {
    throw new Error('distro_worktree_move_malformed')
  }
  return {
    version: 1,
    migrationId: value.migrationId,
    profileId: value.profileId,
    projectId: value.projectId,
    distro: value.distro,
    worktrees: value.worktrees.map(parseWorktree),
    stayed: value.stayed,
    ...(value.driveLinks === undefined ? {} : { driveLinks: value.driveLinks }),
    ...(value.followed === undefined ? {} : { followed: value.followed.map(parseFollowed) }),
    ...(value.lineEndings === 'asked' || value.lineEndings === 'failed'
      ? { lineEndings: value.lineEndings }
      : {}),
    ...(isTextList(value.lineEndingsNotSetIn)
      ? { lineEndingsNotSetIn: value.lineEndingsNotSetIn }
      : {}),
    phase,
    worktreeIds: value.worktreeIds,
    rewrittenStores: value.rewrittenStores,
    createdAt: value.createdAt,
    ...(value.noticeDismissed === true ? { noticeDismissed: true } : {})
  }
}

function parseWorktree(value: unknown): MovingDistroWorktree {
  if (
    !isPlainRecord(value) ||
    !isTextList(value.repoIds) ||
    !isNonEmptyString(value.repoPath) ||
    !isNonEmptyString(value.entry) ||
    !isNonEmptyString(value.oldPath) ||
    !isNonEmptyString(value.targetPath) ||
    !isNonEmptyString(value.targetInDistro) ||
    !isPlainRecord(value.onlyInOldFolder) ||
    !isTextList(value.onlyInOldFolder.names) ||
    typeof value.onlyInOldFolder.total !== 'number' ||
    !(
      value.branch === null ||
      (isNonEmptyString(value.branch) && value.branch.startsWith('refs/heads/'))
    ) ||
    !isNonEmptyString(value.commit) ||
    !/^[0-9a-f]{40,64}$/.test(value.commit)
  ) {
    throw new Error('distro_worktree_move_malformed')
  }
  return {
    repoIds: value.repoIds,
    repoPath: value.repoPath,
    entry: value.entry,
    oldPath: value.oldPath,
    targetPath: value.targetPath,
    targetInDistro: value.targetInDistro,
    onlyInOldFolder: { names: value.onlyInOldFolder.names, total: value.onlyInOldFolder.total },
    branch: value.branch,
    commit: value.commit,
    ...(value.keepsSavedState === true ? { keepsSavedState: true } : {}),
    ...(value.hasNewFolder === true ? { hasNewFolder: true } : {}),
    ...(value.branchIsBack === true ? { branchIsBack: true } : {})
  }
}

function parseFollowed(value: unknown): MovedFolder {
  if (
    !isPlainRecord(value) ||
    !isNonEmptyString(value.from) ||
    !isNonEmptyString(value.to) ||
    !isNonEmptyString(value.toInDistro) ||
    !(value.folderWorkspaceId === undefined || isNonEmptyString(value.folderWorkspaceId))
  ) {
    throw new Error('distro_worktree_move_malformed')
  }
  const { from, to, toInDistro, folderWorkspaceId } = value
  return { from, to, toInDistro, ...(folderWorkspaceId ? { folderWorkspaceId } : {}) }
}

const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isNonEmptyString)

const isPairList = (value: unknown): value is [string, string][] =>
  Array.isArray(value) && value.every((pair) => isTextList(pair) && pair.length === 2)
