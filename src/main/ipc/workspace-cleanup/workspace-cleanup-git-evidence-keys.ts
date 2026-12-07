import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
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
  readWorkspaceCleanupRemoteRefs,
  type WorkspaceCleanupRemoteRefs
} from './workspace-cleanup-remote-refs'

/** Hashes of what each half of a row's Git evidence was read from; equal hashes mean unchanged inputs. */
export type WorkspaceCleanupEvidenceKeys = {
  /** Checkout, HEAD, activity, index and its own remote-tracking refs: what status and ls-files see. */
  local: string
  /** Cached review and coordinator branch tip: a change there can land HEAD and is read at once. */
  review: string
  /** Base tip: what the merge proof compares HEAD against; it moves on nearly every fetch. */
  drift: string
  /** Every remote ref, which only an unpushed answer from `rev-list --not --remotes` depends on. */
  remotes: string
}

export type WorkspaceCleanupEvidenceKeyReader = (
  worktree: Worktree,
  coordinatorBranch: string | null | undefined
) => Promise<WorkspaceCleanupEvidenceKeys | null>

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
  let remoteRefs: Promise<WorkspaceCleanupRemoteRefs | null> | undefined
  return async (worktree, coordinatorBranch) => {
    const [indexMtime, remotes] = await Promise.all([
      readWorktreeIndexMtime(worktree.path),
      (remoteRefs ??= readWorkspaceCleanupRemoteRefs(repo.path, signal))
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
      drift: hashKey([baseOid]),
      remotes: remotes.hash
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
