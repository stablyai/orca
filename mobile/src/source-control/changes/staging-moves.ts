import type { MobileGitStatusEntry } from '../git/git-status-reply-schema'
import { getUnstageablePaths, isMobileGitStageableEntry } from './mobile-git-status'

export type StagingSide = 'staged' | 'unstaged'

/** A file the person staged or unstaged that no status read shows yet. */
export type StagingMove = {
  path: string
  to: StagingSide
  /** What Git is asked to move: a staged rename is two paths. */
  gitPaths: readonly string[]
  /** The branch it was tapped on. */
  branch: string | undefined
}

export type StageableFile = Pick<
  MobileGitStatusEntry,
  'path' | 'oldPath' | 'status' | 'area' | 'submoduleRoot'
>

export function stagingMove(
  file: StageableFile,
  to: StagingSide,
  branch: string | undefined
): StagingMove {
  const gitPaths = to === 'unstaged' ? getUnstageablePaths([file]) : [file.path]
  return { path: file.path, to, gitPaths, branch }
}

function sideOf(entry: MobileGitStatusEntry): StagingSide | undefined {
  return entry.area === 'untracked' ? 'unstaged' : entry.area
}

/** The rows as Git will list them once `moves` have landed. */
export function withStagingMoves(
  entries: MobileGitStatusEntry[],
  moves: readonly StagingMove[]
): MobileGitStatusEntry[] {
  if (moves.length === 0) {
    return entries
  }
  const sides = new Map(moves.map((move) => [move.path, move.to]))
  // A partly staged file has a row on each side, and the move leaves one.
  const there = new Set(
    entries.filter((entry) => sides.get(entry.path) === sideOf(entry)).map((entry) => entry.path)
  )
  return entries.flatMap((entry) => {
    const to = sides.get(entry.path)
    const side = sideOf(entry)
    if (to === undefined || side === undefined || side === to) {
      return [entry]
    }
    if (to === 'staged' && !isMobileGitStageableEntry(entry)) {
      return [entry]
    }
    if (there.has(entry.path)) {
      return []
    }
    return to === 'staged' ? [stagedRow(entry)] : unstagedRows(entry)
  })
}

function stagedRow(entry: MobileGitStatusEntry): MobileGitStatusEntry {
  return {
    ...entry,
    area: 'staged',
    status: entry.status === 'untracked' ? 'added' : entry.status
  }
}

function unstagedRows(entry: MobileGitStatusEntry): MobileGitStatusEntry[] {
  if (entry.status !== 'added' && entry.status !== 'copied' && entry.status !== 'renamed') {
    return [{ ...entry, area: 'unstaged' }]
  }
  const { oldPath, ...file } = entry
  const untracked: MobileGitStatusEntry = { ...file, area: 'untracked', status: 'untracked' }
  return entry.status === 'renamed' && oldPath
    ? [untracked, { path: oldPath, area: 'unstaged', status: 'deleted' }]
    : [untracked]
}
