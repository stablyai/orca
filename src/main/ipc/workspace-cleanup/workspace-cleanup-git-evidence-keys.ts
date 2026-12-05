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
import { readLocalWorktreeGitDir } from './workspace-cleanup-activity'
import {
  resolveWorkspaceCleanupBaseOid,
  type WorkspaceCleanupRepoRefs
} from './workspace-cleanup-merge-evidence'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

/** Hashes of what each half of a row's Git evidence was read from; equal hashes mean unchanged inputs. */
export type WorkspaceCleanupEvidenceKeys = {
  /** Checkout, HEAD, activity, index and its own remote-tracking refs: what status and ls-files see. */
  local: string
  /** Cached review and coordinator branch tip: a change there can land HEAD and is read at once. */
  review: string
  /** Base and all remote refs; they move on nearly every fetch. */
  drift: string
}

export type WorkspaceCleanupEvidenceKeyReader = (
  worktree: Worktree,
  coordinatorBranch: string | null | undefined
) => Promise<WorkspaceCleanupEvidenceKeys | null>

type RemoteRefs = { hash: string; oidsByBranch: Map<string, string[]> }

function hashKey(parts: unknown[]): string {
  return createHash('sha1').update(JSON.stringify(parts)).digest('hex')
}

/** One reader per repo and scan: the remote-ref listing is shared by every row. */
export function createWorkspaceCleanupEvidenceKeyReader(
  repo: Repo,
  prCache: PRCacheView<PRInfo>,
  repoRefs: WorkspaceCleanupRepoRefs,
  signal: AbortSignal | undefined
): WorkspaceCleanupEvidenceKeyReader {
  let remoteRefs: Promise<RemoteRefs | null> | undefined
  return async (worktree, coordinatorBranch) => {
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
      local: hashKey([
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
      review: hashKey([
        coordinatorBranch ?? null,
        coordinatorOid,
        review
          ? [review.number, review.state, review.headSha, review.confirmedContainedHeadOid]
          : null
      ]),
      drift: hashKey([baseOid, remotes.hash])
    }
  }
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
