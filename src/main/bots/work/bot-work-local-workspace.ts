// Local workspace probes and PR-only git-HEAD reads for BotWorkRuntime.
import { access } from 'node:fs/promises'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { isFolderWorkspaceInstanceId, splitWorktreeId } from '../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { readWorkspaceReviewPR } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import { getGitHubPRCacheKeyCandidates } from '../../../shared/github/cache/github-cache-key'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { ScopedWorktreeReads } from '../../runtime/workspaces/catalog/scoped-worktree-row-resolution'
import type { ExternalConversationLinkStore } from '../../external-conversations/external-conversation-links'
import type { BotWorkWorkspace } from './bot-work-types'
import { botWorkWorkspaceName, type BotWorkWorkspaceShow } from './bot-work-workspace-show'
import { readLocalGitBranchForRepo, type RepoCommonDirCache } from './bot-work-local-git-head'

export type { RepoCommonDirCache }

export type BotWorkRepo = ReturnType<ExternalConversationLinkStore['getRepos']>[number]

type BotWorkPrMeta = Partial<Pick<WorktreeMeta, 'linkedPR' | 'suppressedGitHubPR' | 'hostId'>>

type LinkStoreWorktreeMeta = NonNullable<
  ReturnType<ExternalConversationLinkStore['getWorktreeMeta']>
>

export type BotWorkLinkStore = Omit<
  ExternalConversationLinkStore,
  'getWorktreeMeta' | 'getWorktreeMetaForHost' | 'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost'
> & {
  getRepos: () => readonly BotWorkRepo[]
  getGitHubCache: RuntimeStore['getGitHubCache']
  peekWorktreeMetaForHost?: (
    worktreeId: string,
    executionHostId: ExecutionHostId
  ) => BotWorkPrMeta | undefined
  getWorktreeMetaForHost?: (
    worktreeId: string,
    executionHostId: ExecutionHostId
  ) => (LinkStoreWorktreeMeta & BotWorkPrMeta) | undefined
  getWorktreeMeta: (worktreeId: string) => (LinkStoreWorktreeMeta & BotWorkPrMeta) | undefined
  getAllWorktreeMeta: () => Record<string, LinkStoreWorktreeMeta & BotWorkPrMeta>
  getAllWorktreeMetaForHost?: (
    hostId: ExecutionHostId,
    repoId?: string
  ) => Record<string, LinkStoreWorktreeMeta & BotWorkPrMeta>
}

export type PrMetaIndexByRepo = Map<string, Map<string, BotWorkPrMeta | null>>

type CachedPr = NonNullable<
  ReturnType<
    typeof readWorkspaceReviewPR<
      NonNullable<ReturnType<RuntimeStore['getGitHubCache']>['pr'][string]['data']>
    >
  >
>

export function repoMatchesPrCacheKeys(repo: BotWorkRepo, keys: readonly string[]): boolean {
  if (keys.length === 0) {
    return false
  }
  const prefixes = getGitHubPRCacheKeyCandidates(repo, '')
  const active =
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID ? prefixes : prefixes.slice(0, 1)
  return keys.some((key) => active.some((prefix) => key.startsWith(prefix)))
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath)
    return true
  } catch {
    return false
  }
}

/** `check`'s answer under `key`, asked once per batch (in-flight calls coalesce). */
function existsOnce(
  key: string,
  check: () => Promise<boolean>,
  known: Map<string, Promise<boolean>>
): Promise<boolean> {
  let pending = known.get(key)
  if (!pending) {
    pending = check()
    known.set(key, pending)
  }
  return pending
}

/** Only this machine's own disk proves a deletion, with the repository still there: an SSH host,
 *  a stopped WSL distro or an unmounted drive proves nothing. */
export async function isLocalWorkspaceGone(
  repo: BotWorkRepo,
  parsed: { worktreePath: string },
  exists: Map<string, Promise<boolean>>
): Promise<boolean> {
  if (
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    parseWslUncPath(parsed.worktreePath)
  ) {
    return false
  }
  if (
    await existsOnce(
      `worktree:${parsed.worktreePath}`,
      () => pathExists(parsed.worktreePath),
      exists
    )
  ) {
    return false
  }
  // Probe the repo path fresh on a missing worktree so a volume lost mid-batch never closes rows.
  return pathExists(repo.path)
}

function toBotWorkPullRequest(pr: CachedPr): NonNullable<BotWorkWorkspace['pullRequest']> {
  return {
    number: pr.number,
    url: pr.url,
    state: pr.state,
    checks: pr.checksStatus,
    review: pr.reviewDecision ?? null,
    headSha: pr.headSha ?? null
  }
}

function localMetaComparisonKey(worktreePath: string): string {
  const canonical = canonicalWorktreePath(worktreePath)
  return process.platform === 'darwin' ? canonical.normalize('NFC') : canonical
}

function getRepoPrMetaIndex(
  store: BotWorkLinkStore,
  repoId: string,
  prMetaIndexByRepo: PrMetaIndexByRepo
): Map<string, BotWorkPrMeta | null> {
  let index = prMetaIndexByRepo.get(repoId)
  if (index) {
    return index
  }
  index = new Map()
  prMetaIndexByRepo.set(repoId, index)
  const raw = store.getAllWorktreeMetaForHost
    ? store.getAllWorktreeMetaForHost(LOCAL_EXECUTION_HOST_ID, repoId)
    : store.getAllWorktreeMeta?.()
  if (!raw) {
    return index
  }
  for (const [id, meta] of Object.entries(raw)) {
    if (!meta || (meta.linkedPR == null && meta.suppressedGitHubPR == null)) {
      continue
    }
    if (meta.hostId && meta.hostId !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const candidate = splitWorktreeId(id)
    if (!candidate || candidate.repoId !== repoId || !candidate.worktreePath) {
      continue
    }
    const key = localMetaComparisonKey(candidate.worktreePath)
    // Match catalog ambiguity handling: two distinct stored ids folding to one path stay ambiguous.
    index.set(key, index.has(key) ? null : meta)
  }
  return index
}

function readLocalWorktreeMeta(
  store: BotWorkLinkStore,
  worktreeId: string,
  parsed: { repoId: string; worktreePath: string },
  prMetaIndexByRepo: PrMetaIndexByRepo
): BotWorkPrMeta | undefined {
  const exact = store.peekWorktreeMetaForHost
    ? store.peekWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
    : store.getWorktreeMetaForHost
      ? store.getWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
      : (() => {
          const meta = store.getWorktreeMeta?.(worktreeId)
          return !meta?.hostId || meta.hostId === LOCAL_EXECUTION_HOST_ID ? meta : undefined
        })()
  if (exact) {
    return exact
  }
  const index = getRepoPrMetaIndex(store, parsed.repoId, prMetaIndexByRepo)
  if (index.size === 0) {
    return undefined
  }
  return index.get(localMetaComparisonKey(parsed.worktreePath)) ?? undefined
}

/** Fast PR-only workspace read: resolves a local git worktree's branch from `.git`/`HEAD` directly
 *  instead of running `git worktree list --porcelain` across the repository. */
export async function readLocalWorkspacePr(
  showManagedTerminalWorkspace: BotWorkWorkspaceShow,
  store: BotWorkLinkStore,
  repo: BotWorkRepo,
  worktreeId: string,
  parsed: { repoId: string; worktreePath: string },
  reads: ScopedWorktreeReads,
  prMetaIndexByRepo: PrMetaIndexByRepo,
  repoCommonDirCache: RepoCommonDirCache
): Promise<BotWorkWorkspace | null> {
  if (isFolderRepo(repo) || isFolderWorkspaceInstanceId(worktreeId)) {
    return null
  }
  if (
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    parseWslUncPath(parsed.worktreePath)
  ) {
    return readLocalWorkspaceMeta(showManagedTerminalWorkspace, store, repo, worktreeId, reads)
  }
  const head = await readLocalGitBranchForRepo(
    parsed.worktreePath,
    repo,
    repoCommonDirCache,
    localMetaComparisonKey
  )
  if (head.kind === 'fallback') {
    return readLocalWorkspaceMeta(showManagedTerminalWorkspace, store, repo, worktreeId, reads)
  }
  if (head.kind !== 'branch') {
    return null
  }
  const meta = readLocalWorktreeMeta(store, worktreeId, parsed, prMetaIndexByRepo)
  const pr = readWorkspaceReviewPR(
    {
      branch: head.branch,
      linkedPR: meta?.linkedPR ?? null,
      suppressedGitHubPR: meta?.suppressedGitHubPR ?? null
    },
    repo,
    store.getGitHubCache().pr
  )
  return pr
    ? {
        name: botWorkWorkspaceName(worktreeId, { displayName: '', branch: head.branch }),
        branch: head.branch,
        head: '',
        pullRequest: toBotWorkPullRequest(pr)
      }
    : null
}

/** One of this host's surviving worktrees as the work record reads it. */
export async function readLocalWorkspaceMeta(
  showManagedTerminalWorkspace: BotWorkWorkspaceShow,
  store: BotWorkLinkStore,
  repo: BotWorkRepo,
  worktreeId: string,
  reads: ScopedWorktreeReads
): Promise<BotWorkWorkspace> {
  const worktree = await showManagedTerminalWorkspace(`id:${worktreeId}`, undefined, reads)
  // The PR the workspace's row shows: the desktop's cached read, never a GitHub call of its own.
  const pr = readWorkspaceReviewPR(worktree, repo, store.getGitHubCache().pr)
  return {
    name: botWorkWorkspaceName(worktreeId, worktree),
    branch: worktree.branch || null,
    head: worktree.head,
    pullRequest: pr ? toBotWorkPullRequest(pr) : null
  }
}
