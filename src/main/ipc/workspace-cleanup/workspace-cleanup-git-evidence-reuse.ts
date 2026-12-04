import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import { getWorktreeSharedLinkPaths } from '../../git/worktrees/content-paths/worktree-shared-directories'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { Worktree } from '../../../shared/worktree/types'
import { isWorkspaceCleanupHeadLanded } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { readLocalWorktreeGitDir } from './workspace-cleanup-activity'
import type { WorkspaceCleanupGitEvidence } from './workspace-cleanup-git-evidence'
import {
  resolveWorkspaceCleanupBaseOid,
  type WorkspaceCleanupRepoRefs
} from './workspace-cleanup-merge-evidence'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

const DAY_MS = 24 * 60 * 60 * 1000
// Stagger the daily re-read across runs instead of one long pass.
const MAX_AGE_JITTER_MS = 6 * 60 * 60 * 1000

type EvidenceKey = {
  /** Checkout identity, HEAD, activity, index and cached review: any change can turn a keep into a removal. */
  stable: string
  /** Base, coordinator and remote refs: they move on every fetch, and only unlanded HEADs depend on them. */
  drift: string | null
}

type Entry = EvidenceKey & { landed: boolean; evidence: WorkspaceCleanupGitEvidence }

export type WorkspaceCleanupRepoEvidenceReuse = {
  read: (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined,
    readFresh: () => Promise<WorkspaceCleanupGitEvidence>
  ) => Promise<WorkspaceCleanupGitEvidence>
}

export type WorkspaceCleanupGitEvidencePass = {
  forRepo: (
    repo: Repo,
    prCache: PRCacheView<PRInfo>,
    repoRefs: WorkspaceCleanupRepoRefs,
    signal?: AbortSignal
  ) => WorkspaceCleanupRepoEvidenceReuse
  /** Keeps only this pass's kept rows: a removal or would-remove verdict always re-reads next time. */
  commit: (keptWorktreeIds: Iterable<string>) => void
}

/** Runner-only memo of kept workspaces' Git evidence; removal rechecks and manual scans never read it. */
export class WorkspaceCleanupGitEvidenceReuse {
  private entries = new Map<string, Entry>()

  clear(): void {
    this.entries.clear()
  }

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
  const sharedLinkPaths = getWorktreeSharedLinkPaths(repo)
  let remoteRefs: Promise<string | null> | undefined
  const readRemoteRefs = (): Promise<string | null> =>
    (remoteRefs ??= readRemoteRefsHash(repo.path, signal))
  const readKey = async (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined
  ): Promise<EvidenceKey | null> => {
    const indexMtime = await readWorktreeIndexMtime(worktree.path)
    if (indexMtime === null) {
      return null
    }
    const review = readWorkspaceReviewPR(worktree, repo, prCache)
    const [baseOid, coordinatorOid, remotes] = await Promise.all([
      resolveWorkspaceCleanupBaseOid(worktree, repo, repoRefs),
      coordinatorBranch ? repoRefs.commitOid(`refs/heads/${coordinatorBranch}`) : null,
      readRemoteRefs()
    ])
    return {
      stable: JSON.stringify([
        worktree.path,
        repo.path,
        worktree.branch,
        worktree.head,
        worktree.lastActivityAt,
        indexMtime,
        sharedLinkPaths,
        coordinatorBranch ?? null,
        review
          ? [review.number, review.state, review.headSha, review.confirmedContainedHeadOid]
          : null
      ]),
      drift: remotes === null ? null : JSON.stringify([baseOid, coordinatorOid, remotes])
    }
  }
  return {
    read: async (worktree, coordinatorBranch, readFresh) => {
      const key = await readKey(worktree, coordinatorBranch).catch(() => null)
      const entry = key ? prior.get(worktree.id) : undefined
      if (key && entry && isReusable(entry, key, worktree.id, now)) {
        next.set(worktree.id, entry)
        return entry.evidence
      }
      const evidence = await readFresh()
      // Failed reads carry no checkedAt; they retry next run.
      if (key && evidence.checkedAt !== null) {
        next.set(worktree.id, {
          ...key,
          landed: isWorkspaceCleanupHeadLanded(evidence.merge),
          evidence: compactEvidence(evidence)
        })
      }
      return evidence
    }
  }
}

function isReusable(entry: Entry, key: EvidenceKey, worktreeId: string, now: number): boolean {
  if (entry.stable !== key.stable || entry.evidence.checkedAt === null) {
    return false
  }
  if (now - entry.evidence.checkedAt >= maxReuseAgeMs(worktreeId)) {
    return false
  }
  // Base and remotes only move forward on fetch, which can land work but never unland it; a rewind
  // that did would only look removable, and removal re-reads every workspace first.
  return entry.landed || (key.drift !== null && entry.drift === key.drift)
}

function maxReuseAgeMs(worktreeId: string): number {
  const bucket = createHash('sha1').update(worktreeId).digest().readUInt32BE(0)
  return DAY_MS - (bucket % MAX_AGE_JITTER_MS)
}

function compactEvidence(evidence: WorkspaceCleanupGitEvidence): WorkspaceCleanupGitEvidence {
  const files = evidence.atRiskLocalFiles
  if (!files?.paths) {
    return evidence
  }
  // Run rows need only the count and samples; removal re-reads the full list.
  const { paths: _paths, ...summary } = files
  return { ...evidence, atRiskLocalFiles: summary }
}

/** Git rewrites the index on add, commit, stash, reset and checkout, all of which can clear a protection. */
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

async function readRemoteRefsHash(
  repoPath: string,
  signal: AbortSignal | undefined
): Promise<string | null> {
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
    return createHash('sha1').update(stdout).digest('hex')
  } catch {
    return null
  }
}
