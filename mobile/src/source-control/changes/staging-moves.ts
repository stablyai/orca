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

// Unstaging one of these leaves it untracked.
function isNewInIndex({ status }: MobileGitStatusEntry): boolean {
  return status === 'added' || status === 'copied' || status === 'renamed'
}

/** The rows as Git will list them once `moves` have landed. */
export function withStagingMoves(
  entries: MobileGitStatusEntry[],
  moves: readonly StagingMove[]
): MobileGitStatusEntry[] {
  let shown = entries
  // In the order they were tapped: a move can take one half of a rename that an earlier one split.
  for (let start = 0; start < moves.length;) {
    const { to } = moves[start]!
    const turn = moves.findIndex((move, index) => index > start && move.to !== to)
    const end = turn === -1 ? moves.length : turn
    shown = movedTo(shown, to, new Set(moves.slice(start, end).map((move) => move.path)))
    start = end
  }
  return shown
}

function movedTo(
  entries: MobileGitStatusEntry[],
  to: StagingSide,
  paths: ReadonlySet<string>
): MobileGitStatusEntry[] {
  const moving = entries.filter((entry) => paths.has(entry.path))
  // A partly staged file has a row on each side, and the move leaves one.
  const there = new Set(moving.filter((entry) => sideOf(entry) === to).map((entry) => entry.path))
  const leftNew = new Set(
    to === 'unstaged'
      ? moving
          .filter((entry) => entry.area === 'staged' && isNewInIndex(entry))
          .map((entry) => entry.path)
      : []
  )
  const deleted = new Set(
    moving
      .filter((entry) => entry.area === 'unstaged' && entry.status === 'deleted')
      .map((entry) => entry.path)
  )
  // Added and then deleted again: once the index follows, nothing of it is left.
  const gone = new Set(
    moving
      .filter(
        ({ area, status, path }) => area === 'staged' && status === 'added' && deleted.has(path)
      )
      .map((entry) => entry.path)
  )
  return entries.flatMap((entry) => {
    const side = sideOf(entry)
    if (!paths.has(entry.path) || side === undefined) {
      return [entry]
    }
    if (gone.has(entry.path)) {
      return []
    }
    if (side === to) {
      return leftNew.has(entry.path) ? [] : [entry]
    }
    if (to === 'staged' && !isMobileGitStageableEntry(entry)) {
      return [entry]
    }
    if (there.has(entry.path) && !leftNew.has(entry.path)) {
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
  if (!isNewInIndex(entry)) {
    return [{ ...entry, area: 'unstaged' }]
  }
  const { oldPath, ...file } = entry
  const untracked: MobileGitStatusEntry = { ...file, area: 'untracked', status: 'untracked' }
  return entry.status === 'renamed' && oldPath
    ? [untracked, { path: oldPath, area: 'unstaged', status: 'deleted' }]
    : [untracked]
}
