export type FileExplorerDirLoadToken = {
  dirPath: string
  revision: number
  session: number
}

export type FileExplorerDirLoadSession = number

export type FileExplorerDirLoadTracker = {
  begin: (dirPath: string) => FileExplorerDirLoadToken
  isCurrent: (token: FileExplorerDirLoadToken) => boolean
  getSession: () => FileExplorerDirLoadSession
  isSessionCurrent: (session: FileExplorerDirLoadSession) => boolean
  /** Marks a begun read settled, so its dir no longer counts as outstanding demand. */
  finish: (token: FileExplorerDirLoadToken) => void
  /** Whether a read of a matching dir is still outstanding. */
  hasOutstanding: (matches: (dirPath: string) => boolean) => boolean
  /** Supersedes every read of a matching dir; returns the dirs that had one outstanding. */
  invalidateSubtree: (matches: (dirPath: string) => boolean) => string[]
  reset: () => void
}

export function createFileExplorerDirLoadTracker(): FileExplorerDirLoadTracker {
  let session = 0
  // Revisions outlive their reads so late completions are rejected; only outstanding reads are demand.
  const revisionsByDir = new Map<string, number>()
  const outstandingRevisionByDir = new Map<string, number>()

  return {
    begin: (dirPath) => {
      const revision = (revisionsByDir.get(dirPath) ?? 0) + 1
      revisionsByDir.set(dirPath, revision)
      outstandingRevisionByDir.set(dirPath, revision)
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
        outstandingRevisionByDir.delete(token.dirPath)
      }
    },
    hasOutstanding: (matches) => {
      for (const dirPath of outstandingRevisionByDir.keys()) {
        if (matches(dirPath)) {
          return true
        }
      }
      return false
    },
    invalidateSubtree: (matches) => {
      const outstanding: string[] = []
      for (const [dirPath, revision] of revisionsByDir) {
        if (matches(dirPath)) {
          revisionsByDir.set(dirPath, revision + 1)
          if (outstandingRevisionByDir.delete(dirPath)) {
            outstanding.push(dirPath)
          }
        }
      }
      return outstanding
    },
    reset: () => {
      session += 1
      revisionsByDir.clear()
      outstandingRevisionByDir.clear()
    }
  }
}
