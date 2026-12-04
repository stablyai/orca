import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { Worktree } from '../../../shared/worktree/types'
import { isWorkspaceCleanupHeadLanded } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { readLocalWorktreeGitDir } from './workspace-cleanup-activity'
import type {
  WorkspaceCleanupGitEvidenceHalves,
  WorkspaceCleanupGitEvidenceParts,
  WorkspaceCleanupLocalGitEvidence
} from './workspace-cleanup-git-evidence'
import {
  resolveWorkspaceCleanupBaseOid,
  type WorkspaceCleanupRepoRefs
} from './workspace-cleanup-merge-evidence'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

const DAY_MS = 24 * 60 * 60 * 1000
// Stagger the daily re-read across runs instead of one long pass.
const MAX_AGE_JITTER_MS = 6 * 60 * 60 * 1000

type EvidenceKeys = {
  /** Checkout, HEAD, activity, index and its own remote-tracking refs: what status and ls-files see. */
  local: string
  /** Cached review and coordinator branch name. */
  review: string
  /** Base, coordinator and all remote refs; they move on every fetch. */
  drift: string
}

type Entry = WorkspaceCleanupGitEvidenceHalves & { keys: EvidenceKeys; landed: boolean }

type RemoteRefs = { hash: string; oidsByBranch: Map<string, string[]> }

export type WorkspaceCleanupRepoEvidenceReuse = {
  read: (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined,
    parts: WorkspaceCleanupGitEvidenceParts
  ) => Promise<WorkspaceCleanupGitEvidenceHalves | null>
  /** The checkout's filesystem stopped answering: read the repo's remaining rows fresh. */
  markFilesystemStalled: () => void
}

export type WorkspaceCleanupGitEvidencePass = {
  forRepo: (
    repo: Repo,
    prCache: PRCacheView<PRInfo>,
    repoRefs: WorkspaceCleanupRepoRefs,
    signal?: AbortSignal
  ) => WorkspaceCleanupRepoEvidenceReuse
  /** Keeps only rows this pass kept, so a would-remove row is always re-read. */
  commit: (keptWorktreeIds: Iterable<string>) => void
}

/** Runner-only memo of kept rows' Git evidence; manual scans and removal rechecks never read it. */
export class WorkspaceCleanupGitEvidenceReuse {
  private entries = new Map<string, Entry>()

  beginPass(options: { reuse: boolean; now: number }): WorkspaceCleanupGitEvidencePass {
    const prior = options.reuse ? this.entries : new Map<string, Entry>()
    const next = new Map<string, Entry>()
    return {
      forRepo: (repo, prCache, repoRefs, signal) =>
        repoEvidenceReuse({ repo, prCache, repoRefs, signal, prior, next, now: options.now }),
      commit: (keptWorktreeIds) => {
        const kept = new Map<string, Entry>()
        for (const id of keptWorktreeIds) {
          const entry = next.get(id)
          if (entry) {
            kept.set(id, entry)
          }
        }
        this.entries = kept
      }
    }
  }
}

function repoEvidenceReuse(args: {
  repo: Repo
  prCache: PRCacheView<PRInfo>
  repoRefs: WorkspaceCleanupRepoRefs
  signal?: AbortSignal
  prior: ReadonlyMap<string, Entry>
  next: Map<string, Entry>
  now: number
}): WorkspaceCleanupRepoEvidenceReuse {
  const { repo, prCache, repoRefs, signal, prior, next, now } = args
  let remoteRefs: Promise<RemoteRefs | null> | undefined
  const readKeys = async (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined
  ): Promise<EvidenceKeys | null> => {
    const [indexMtime, remotes] = await Promise.all([
      readWorktreeIndexMtime(worktree.path),
      (remoteRefs ??= readRemoteRefs(repo.path, signal))
    ])
    if (indexMtime === null || remotes === null) {
      return null
    }
    const [baseOid, coordinatorOid] = await Promise.all([
      resolveWorkspaceCleanupBaseOid(worktree, repo, repoRefs),
      coordinatorBranch ? repoRefs.commitOid(`refs/heads/${coordinatorBranch}`) : null
    ])
    const review = readWorkspaceReviewPR(worktree, repo, prCache)
    const branchName = worktree.branch.replace(/^refs\/heads\//, '')
    return {
      local: JSON.stringify([
        worktree.path,
        repo.path,
        worktree.branch,
        worktree.head,
        worktree.lastActivityAt,
        indexMtime,
        // orca.yaml shared directories are not keyed; a change there only delays a cleanup.
        repo.symlinkPaths ?? [],
        // Status reads upstream ahead/behind, and the upstream is usually the same-named remote branch.
        remotes.oidsByBranch.get(branchName) ?? []
      ]),
      review: JSON.stringify([
        coordinatorBranch ?? null,
        review
          ? [review.number, review.state, review.headSha, review.confirmedContainedHeadOid]
          : null
      ]),
      drift: JSON.stringify([baseOid, coordinatorOid, remotes.hash])
    }
  }
  // The index read cannot cancel: after one timeout, stop queueing more on a hung mount.
  let filesystemStalled = false
  const readKeysWithinDeadline = async (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined
  ): Promise<EvidenceKeys | null> => {
    if (filesystemStalled) {
      return null
    }
    try {
      return await withWorkspaceCleanupTimeout(
        () => readKeys(worktree, coordinatorBranch).catch(() => null),
        WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
        'Timed out reading the cleanup evidence fingerprint.',
        signal
      )
    } catch (error) {
      if (error instanceof WorkspaceCleanupScanCancelledError) {
        throw error
      }
      filesystemStalled = true
      console.warn('Workspace cleanup evidence fingerprint timed out', repo.id)
      return null
    }
  }
  return {
    markFilesystemStalled: () => {
      filesystemStalled = true
    },
    read: async (worktree, coordinatorBranch, parts) => {
      const keys = await readKeysWithinDeadline(worktree, coordinatorBranch)
      const entry = keys ? prior.get(worktree.id) : undefined
      const localReused = Boolean(
        keys && entry && entry.keys.local === keys.local && isFresh(entry, worktree.id, now)
      )
      const local = localReused && entry ? entry.local : await parts.readLocal()
      if (!local) {
        return null
      }
      const refs =
        localReused && entry && keys && refsReusable(entry, keys)
          ? entry.refs
          : await parts.readRefs(local)
      if (keys) {
        next.set(worktree.id, {
          keys,
          landed: isWorkspaceCleanupHeadLanded(refs.merge),
          local: compactLocalEvidence(local),
          refs
        })
      }
      return { local, refs }
    }
  }
}

function isFresh(entry: Entry, worktreeId: string, now: number): boolean {
  const age = now - entry.local.checkedAt
  // A clock set back would otherwise stretch the entry's life.
  return age >= 0 && age < maxReuseAgeMs(worktreeId)
}

function refsReusable(entry: Entry, keys: EvidenceKeys): boolean {
  if (entry.keys.review !== keys.review) {
    return false
  }
  // A base that moves forward can land work but never unland it; removal re-reads anyway.
  return entry.landed || entry.keys.drift === keys.drift
}

function maxReuseAgeMs(worktreeId: string): number {
  const bucket = createHash('sha1').update(worktreeId).digest().readUInt32BE(0)
  return DAY_MS - (bucket % MAX_AGE_JITTER_MS)
}

// Run rows need only the count and samples; removal re-reads the full list.
function compactLocalEvidence(
  local: WorkspaceCleanupLocalGitEvidence
): WorkspaceCleanupLocalGitEvidence {
  if (!local.atRiskLocalFiles.paths) {
    return local
  }
  const { paths: _paths, ...summary } = local.atRiskLocalFiles
  return { ...local, atRiskLocalFiles: summary }
}

/** Git rewrites the index on add, commit, stash, reset and checkout, which can clear a protection. */
async function readWorktreeIndexMtime(worktreePath: string): Promise<number | null> {
  const gitPath = path.join(worktreePath, '.git')
  const gitDir =
    (await readLocalWorktreeGitDir(worktreePath, gitPath, (file) => readFile(file, 'utf8'))) ??
    gitPath
  try {
    return (await stat(path.join(gitDir, 'index'))).mtimeMs
  } catch {
    return null
  }
}

async function readRemoteRefs(
  repoPath: string,
  signal: AbortSignal | undefined
): Promise<RemoteRefs | null> {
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
