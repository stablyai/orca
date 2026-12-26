import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'

export type FileExplorerDirLoadToken = {
  dirPath: string
  revision: number
  session: number
}

export type FileExplorerDirLoadSession = number

/** Subtrees invalidated after a watch began, for work that captured dirs before an await. */
export type FileExplorerDirInvalidationWatch = {
  invalidatedSince: (dirPath: string) => boolean
  end: () => void
}

export type FileExplorerDirLoadTracker = {
  begin: (dirPath: string) => FileExplorerDirLoadToken
  isCurrent: (token: FileExplorerDirLoadToken) => boolean
  getSession: () => FileExplorerDirLoadSession
  isSessionCurrent: (session: FileExplorerDirLoadSession) => boolean
  /** Marks a begun read settled, so its dir no longer counts as outstanding demand. */
  finish: (token: FileExplorerDirLoadToken) => void
  /** A tracked dir with a read outstanding that names this path as the platform compares paths. */
  findOutstanding: (dirPath: string) => string | undefined
  /** Supersedes every read of a matching dir; returns the dirs that had one outstanding. */
  invalidateSubtree: (matches: (dirPath: string) => boolean) => string[]
  /** Tracks invalidations of the dirs captured before an await, until `end()`. */
  watchInvalidations: (candidatePaths: readonly string[]) => FileExplorerDirInvalidationWatch
  reset: () => void
}

export function createFileExplorerDirLoadTracker(): FileExplorerDirLoadTracker {
  let session = 0
  let nextRevision = 0
  const outstandingRevisionByDir = new Map<string, number>()
  // Outstanding dirs by comparison key: equivalent spellings (Windows case) share one entry.
  const outstandingByKey = new Map<string, Set<string>>()
  const activeWatches = new Map<Set<string>, Set<string>>()

  const markOutstanding = (dirPath: string, revision: number): void => {
    outstandingRevisionByDir.set(dirPath, revision)
    const key = normalizeRuntimePathForComparison(dirPath)
    const spellings = outstandingByKey.get(key)
    if (spellings) {
      spellings.add(dirPath)
    } else {
      outstandingByKey.set(key, new Set([dirPath]))
    }
  }
  const clearOutstanding = (dirPath: string): void => {
    outstandingRevisionByDir.delete(dirPath)
    const key = normalizeRuntimePathForComparison(dirPath)
    const spellings = outstandingByKey.get(key)
    spellings?.delete(dirPath)
    if (spellings?.size === 0) {
      outstandingByKey.delete(key)
    }
  }

  return {
    begin: (dirPath) => {
      const revision = ++nextRevision
      markOutstanding(dirPath, revision)
      return { dirPath, revision, session }
    },
    isCurrent: (token) =>
      token.session === session && outstandingRevisionByDir.get(token.dirPath) === token.revision,
    getSession: () => session,
    isSessionCurrent: (snapshot) => snapshot === session,
    finish: (token) => {
      if (
        token.session === session &&
        outstandingRevisionByDir.get(token.dirPath) === token.revision
      ) {
        clearOutstanding(token.dirPath)
      }
    },
    findOutstanding: (dirPath) => {
      const spellings = outstandingByKey.get(normalizeRuntimePathForComparison(dirPath))
      return spellings?.values().next().value
    },
    invalidateSubtree: (matches) => {
      for (const [candidates, invalidated] of activeWatches) {
        for (const dirPath of candidates) {
          if (matches(dirPath)) {
            candidates.delete(dirPath)
            invalidated.add(dirPath)
          }
        }
      }
      const outstanding: string[] = []
      for (const dirPath of outstandingRevisionByDir.keys()) {
        if (matches(dirPath)) {
          clearOutstanding(dirPath)
          outstanding.push(dirPath)
        }
      }
      return outstanding
    },
    watchInvalidations: (candidatePaths) => {
      const candidates = new Set(candidatePaths)
      const invalidated = new Set<string>()
      if (candidates.size > 0) {
        activeWatches.set(candidates, invalidated)
      }
      return {
        invalidatedSince: (dirPath) => invalidated.has(dirPath),
        end: () => {
          activeWatches.delete(candidates)
          candidates.clear()
          invalidated.clear()
        }
      }
    },
    reset: () => {
      session += 1
      nextRevision = 0
      outstandingRevisionByDir.clear()
      outstandingByKey.clear()
      for (const [candidates, invalidated] of activeWatches) {
        candidates.clear()
        invalidated.clear()
      }
      activeWatches.clear()
    }
  }
}

/** Fence captured directories while the root reads, before expanded reads have their own tokens. */
export function trackFileExplorerExpandedRefresh(
  tracker: FileExplorerDirLoadTracker,
  capturedDirs: readonly string[]
): { finish: () => string[]; abandon: (error: unknown) => never } {
  const invalidations = tracker.watchInvalidations(capturedDirs)
  return {
    finish: () => {
      const recheckedDirs = capturedDirs.filter(
        (dirPath) => !invalidations.invalidatedSince(dirPath)
      )
      invalidations.end()
      return recheckedDirs
    },
    abandon: (error) => {
      invalidations.end()
      throw error
    }
  }
}
