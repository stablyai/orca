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
  /** Records invalidations until `end()`, so dirs captured before an await can be dropped. */
  watchInvalidations: () => FileExplorerDirInvalidationWatch
  reset: () => void
}

export function createFileExplorerDirLoadTracker(): FileExplorerDirLoadTracker {
  let session = 0
  // Revisions outlive their reads so late completions are rejected; only outstanding reads are demand.
  const revisionsByDir = new Map<string, number>()
  const outstandingRevisionByDir = new Map<string, number>()
  // Outstanding dirs by comparison key: equivalent spellings (Windows case) share one entry.
  const outstandingByKey = new Map<string, Set<string>>()
  let invalidationSeq = 0
  let activeWatches = 0
  const invalidations: { seq: number; matches: (dirPath: string) => boolean }[] = []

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
  const clearOutstanding = (dirPath: string): boolean => {
    if (!outstandingRevisionByDir.delete(dirPath)) {
      return false
    }
    const key = normalizeRuntimePathForComparison(dirPath)
    const spellings = outstandingByKey.get(key)
    spellings?.delete(dirPath)
    if (spellings?.size === 0) {
      outstandingByKey.delete(key)
    }
    return true
  }

  return {
    begin: (dirPath) => {
      const revision = (revisionsByDir.get(dirPath) ?? 0) + 1
      revisionsByDir.set(dirPath, revision)
      markOutstanding(dirPath, revision)
      return { dirPath, revision, session }
    },
    isCurrent: (token) =>
      token.session === session && revisionsByDir.get(token.dirPath) === token.revision,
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
      invalidationSeq++
      if (activeWatches > 0) {
        invalidations.push({ seq: invalidationSeq, matches })
      }
      const outstanding: string[] = []
      for (const [dirPath, revision] of revisionsByDir) {
        if (matches(dirPath)) {
          revisionsByDir.set(dirPath, revision + 1)
          if (clearOutstanding(dirPath)) {
            outstanding.push(dirPath)
          }
        }
      }
      return outstanding
    },
    watchInvalidations: () => {
      activeWatches++
      const since = invalidationSeq
      let ended = false
      return {
        invalidatedSince: (dirPath) =>
          invalidations.some((entry) => entry.seq > since && entry.matches(dirPath)),
        end: () => {
          if (ended) {
            return
          }
          ended = true
          activeWatches--
          // Kept only while some watch may still ask; a quiet tree holds none.
          if (activeWatches === 0) {
            invalidations.length = 0
          }
        }
      }
    },
    reset: () => {
      session += 1
      revisionsByDir.clear()
      outstandingRevisionByDir.clear()
      outstandingByKey.clear()
    }
  }
}
