import { createHash } from 'node:crypto'
import { normalizeRuntimePathForLocalPlatform } from '#shared/file-access/cross-platform-path'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../../git/command-runner/git-environment/git-process-env'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

export type WorkspaceCleanupRemoteRefs = {
  hash: string
  oidsByBranch: Map<string, string[]>
  tipRefsByOid: ReadonlyMap<string, readonly string[]>
  refsByBranch: ReadonlyMap<string, readonly string[]>
}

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
    load: () => Promise<WorkspaceCleanupRemoteRefs | null>,
    now: number,
    reuse: boolean
  ): Promise<WorkspaceCleanupRemoteRefs | null> {
    const key = normalizeRuntimePathForLocalPlatform(repoPath, process.platform)
    const cached = this.listings.get(key)
    this.listings.delete(key)
    if (!reuse) {
      // A manual scan also invalidates the scheduled answer for this repo.
      return load()
    }
    if (cached && now >= cached.startedAt && now - cached.startedAt < FRESH_MS) {
      this.listings.set(key, cached)
      return cached.result
    }

    const result = load()
    const listing = { startedAt: now, result, branches: 0 }
    this.listings.set(key, listing)
    this.trim()
    void result.then((refs) => {
      if (this.listings.get(key) !== listing) {
        return
      }
      // A failed listing is retried next pass: without it no row can reuse its evidence.
      if (!refs || refs.oidsByBranch.size > MAX_BRANCHES) {
        this.listings.delete(key)
        return
      }
      listing.branches = refs.oidsByBranch.size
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

/** One listing per repo and pass: every remote ref's tip, hashed, and grouped by branch name. */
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
          admissionTier: 'background',
          signal
        }),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out listing remote refs.',
      signal
    )
    const oidsByBranch = new Map<string, string[]>()
    const tipRefsByOid = new Map<string, string[]>()
    const refsByBranch = new Map<string, string[]>()
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.trimEnd()
      const tipMatch = /^([0-9a-f]{40,64}) (refs\/remotes\/.+)$/i.exec(line)
      if (tipMatch) {
        const oid = tipMatch[1]!.toLowerCase()
        const refName = tipMatch[2]!
        const refs = tipRefsByOid.get(oid) ?? []
        refs.push(refName)
        tipRefsByOid.set(oid, refs)
      }
      // A slash in a remote name hides its refs here, which can only delay a cleanup.
      const match = /^(\S+) (refs\/remotes\/[^/]+\/(.+))$/.exec(line)
      if (match) {
        const branchName = match[3]!
        const oids = oidsByBranch.get(branchName) ?? []
        oids.push(match[1]!)
        oidsByBranch.set(branchName, oids)
        const branchRefs = refsByBranch.get(branchName) ?? []
        branchRefs.push(match[2]!)
        refsByBranch.set(branchName, branchRefs)
      }
    }
    return {
      hash: createHash('sha1').update(stdout).digest('hex'),
      oidsByBranch,
      tipRefsByOid,
      refsByBranch
    }
  } catch {
    return null
  }
}
