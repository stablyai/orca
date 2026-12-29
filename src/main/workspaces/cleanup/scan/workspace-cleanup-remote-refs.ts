import { createHash } from 'node:crypto'
import { normalizeRuntimePathForLocalPlatform } from '#shared/file-access/cross-platform-path'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../../git/command-runner/git-environment/git-process-env'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

export type WorkspaceCleanupRemoteRefs = { hash: string; oidsByBranch: Map<string, string[]> }

const FRESH_MS = 6 * 60 * 60 * 1000
const MAX_REPOS = 64
const MAX_BRANCHES = 100_000

type Listing = {
  startedAt: number
  result: Promise<WorkspaceCleanupRemoteRefs | null>
  branches: number
}

/** In-memory fingerprints for the runner's advisory scan only. Removal always rechecks Git. */
export class WorkspaceCleanupRemoteRefCache {
  private readonly listings = new Map<string, Listing>()

  read(
    repoPath: string,
    signal: AbortSignal | undefined,
    now: number,
    reuse: boolean
  ): Promise<WorkspaceCleanupRemoteRefs | null> {
    const key = normalizeRuntimePathForLocalPlatform(repoPath, process.platform)
    const cached = this.listings.get(key)
    this.listings.delete(key)
    if (!reuse) {
      // A manual scan also invalidates the scheduled answer for this repo.
      return readWorkspaceCleanupRemoteRefs(repoPath, signal)
    }
    if (cached && now >= cached.startedAt && now - cached.startedAt < FRESH_MS) {
      this.listings.set(key, cached)
      return cached.result
    }

    // Share the pending read, including failures: a null fingerprint uses the existing
    // read budget instead of lending an old fingerprint to fresh evidence.
    const result = readWorkspaceCleanupRemoteRefs(repoPath, signal)
    const listing = { startedAt: now, result, branches: 0 }
    this.listings.set(key, listing)
    void result.then((refs) => {
      if (this.listings.get(key) !== listing) {
        return
      }
      if (signal?.aborted || (refs && refs.oidsByBranch.size > MAX_BRANCHES)) {
        this.listings.delete(key)
        return
      }
      listing.branches = refs?.oidsByBranch.size ?? 0
      this.trim()
    })
    return result
  }

  private trim(): void {
    let branches = 0
    for (const listing of this.listings.values()) {
      branches += listing.branches
    }
    for (const [key, listing] of this.listings) {
      if (this.listings.size <= MAX_REPOS && branches <= MAX_BRANCHES) {
        break
      }
      this.listings.delete(key)
      branches -= listing.branches
    }
  }
}

async function readWorkspaceCleanupRemoteRefs(
  repoPath: string,
  signal: AbortSignal | undefined
): Promise<WorkspaceCleanupRemoteRefs | null> {
  try {
    const { stdout } = await withWorkspaceCleanupTimeout(
      (signal) =>
        gitExecFileAsync(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/remotes'], {
          cwd: repoPath,
          env: offlineGitEnv(),
          signal
        }),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out listing remote refs.',
      signal
    )
    const oidsByBranch = new Map<string, string[]>()
    for (const line of stdout.split('\n')) {
      // A slash in a remote name hides its refs here, which can only delay a cleanup.
      const match = /^(\S+) refs\/remotes\/[^/]+\/(.+)$/.exec(line)
      if (match) {
        const oids = oidsByBranch.get(match[2]) ?? []
        oids.push(match[1])
        oidsByBranch.set(match[2], oids)
      }
    }
    return { hash: createHash('sha1').update(stdout).digest('hex'), oidsByBranch }
  } catch {
    return null
  }
}
