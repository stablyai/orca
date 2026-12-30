import { createHash } from 'node:crypto'
import { BoundedMap } from '#shared/collections/bounded-map'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../../git/command-runner/git-environment/git-process-env'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

export type WorkspaceCleanupRemoteRefs = { hash: string; oidsByBranch: Map<string, string[]> }
export const WORKSPACE_CLEANUP_REMOTE_REFS_REUSE_MS = 6 * 60 * 60 * 1000
const MAX_REMOTE_REFS_CACHE_ENTRIES = 64

export type WorkspaceCleanupRemoteRefsLoader = (
  repoPath: string,
  signal: AbortSignal | undefined
) => Promise<WorkspaceCleanupRemoteRefs | null>

type RemoteRefsCacheEntry = {
  listing: WorkspaceCleanupRemoteRefs | null
  loadedAt: number
  expiresAt: number
  inFlight: Promise<WorkspaceCleanupRemoteRefs | null> | null
}

/** Reuses a repo's last remote-refs listing for scheduled passes; user-asked runs read fresh. */
export class WorkspaceCleanupRemoteRefsCache {
  private readonly entries = new BoundedMap<string, RemoteRefsCacheEntry>({
    maxEntries: MAX_REMOTE_REFS_CACHE_ENTRIES
  })

  constructor(
    private readonly load: WorkspaceCleanupRemoteRefsLoader = readWorkspaceCleanupRemoteRefs
  ) {}

  read(
    repoPath: string,
    signal: AbortSignal | undefined,
    options: { now: number; reuse: boolean }
  ): Promise<WorkspaceCleanupRemoteRefs | null> {
    if (!options.reuse) {
      return this.load(repoPath, signal).catch(() => null)
    }
    const key = normalizeRuntimePathForComparison(repoPath)
    const cached = this.entries.get(key)
    if (cached?.inFlight) {
      return cached.inFlight
    }
    if (cached && cached.loadedAt <= options.now && options.now < cached.expiresAt) {
      return Promise.resolve(cached.listing)
    }
    const previousListing = cached?.listing ?? null
    const entry: RemoteRefsCacheEntry = {
      listing: previousListing,
      loadedAt: options.now,
      expiresAt: options.now + WORKSPACE_CLEANUP_REMOTE_REFS_REUSE_MS,
      inFlight: null
    }
    const promise = this.load(repoPath, signal)
      .catch(() => null)
      .then((listing) => {
        const retained = this.entries.peek(key) === entry
        entry.inFlight = null
        if (listing !== null) {
          entry.listing = listing
        } else if (signal?.aborted) {
          if (retained) {
            // A cancelled scan is not a failed refresh, so the next pass may try again.
            if (cached) {
              entry.listing = cached.listing
              entry.loadedAt = cached.loadedAt
              entry.expiresAt = cached.expiresAt
            } else {
              this.entries.delete(key)
            }
          }
          return null
        }
        if (retained) {
          entry.loadedAt = options.now
          entry.expiresAt = options.now + WORKSPACE_CLEANUP_REMOTE_REFS_REUSE_MS
        }
        return entry.listing
      })
    entry.inFlight = promise
    this.entries.set(key, entry)
    return promise
  }
}

/** Every remote ref's tip, hashed, and grouped by branch name. */
export async function readWorkspaceCleanupRemoteRefs(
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
