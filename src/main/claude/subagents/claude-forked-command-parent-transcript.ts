// The parent session transcript forked commands are found beside, looked up once per acquisition.

import {
  claudeForkedChildTranscript,
  locateClaudeForkedParentTranscript
} from './claude-forked-command-transcript-file'

type ParentSearch = { found: Promise<string | null>; stop: AbortController; waiters: number }
type ParentRoute = { projectsDir: string; cwd: string; providerSessionId: string }

/** One acquisition's parent transcript, found once and shared by its forks; a long cwd's projects
 *  listing is streamed twice at most. */
export class ClaudeForkedParentTranscript {
  private found: string | null = null
  private search: ParentSearch | null = null
  private scans = 0
  private disposed = false

  /** `signal` is the asking fork's own: a search no fork still waits on stops at once. */
  async locate(
    route: ParentRoute,
    taskId: string,
    scan: boolean,
    signal: AbortSignal
  ): Promise<string | null> {
    if (!this.found && !this.disposed && !signal.aborted) {
      // A search its last waiter just abandoned is not joined.
      const search =
        this.search && !this.search.stop.signal.aborted
          ? this.search
          : (this.search = this.start(route, scan))
      search.waiters++
      const leave = () => {
        if (--search.waiters === 0) {
          search.stop.abort()
        }
      }
      signal.addEventListener('abort', leave, { once: true })
      try {
        this.found = await search.found
      } finally {
        signal.removeEventListener('abort', leave)
        if (!signal.aborted) {
          search.waiters--
        }
      }
    }
    return this.found && claudeForkedChildTranscript(this.found, route.providerSessionId, taskId)
  }

  dispose(): void {
    this.disposed = true
    this.search?.stop.abort()
  }

  private start(route: ParentRoute, scan: boolean): ParentSearch {
    const wide = scan && this.scans < 2
    this.scans += wide ? 1 : 0
    const stop = new AbortController()
    const search: ParentSearch = { found: Promise.resolve(null), stop, waiters: 0 }
    search.found = locateClaudeForkedParentTranscript(
      { projectsDir: route.projectsDir, cwd: route.cwd, sessionId: route.providerSessionId },
      { scan: wide, signal: stop.signal }
    ).finally(() => {
      if (this.search === search) {
        this.search = null
      }
      // An abandoned scan leaves its turn to a later fork.
      this.scans -= wide && stop.signal.aborted ? 1 : 0
    })
    return search
  }
}
