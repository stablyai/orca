import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  parseExactWorktreeIdSelector,
  type RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { composeWorktreeId, worktreeIdentityKey } from '../../../../shared/worktree/id'
import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { differentCheckoutAtPathError } from '../../../../shared/worktree/removal/removal'
import { resolveLocalProjectRuntimesForRepos } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { resolveWorktreeRemovalRepoOwner } from '../../../workspaces/removal/worktree-removal-repo-owner'
import {
  captureAcceptedCheckoutGuard,
  type AcceptedCheckoutGuard
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import {
  projectRepoWorktreeRows,
  scanRepoWorktreeRows,
  type RepoWorktreeRowDeps
} from '../catalog/repo-worktree-row-resolution'
import { adoptUnicodeVariantWorktreeMeta } from '../../../workspaces/catalog/unicode-variant-worktree-meta'
import { assertWslMoveWorkspaceWritable } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'

export type ResolvedRuntimeWorktreeRemovalTarget = RuntimeWorktreeRemovalTarget & {
  repo: Repo | undefined
  hostId?: ExecutionHostId
  instanceId?: string
  checkoutGuard?: AcceptedCheckoutGuard
}

type RemovalTargetReads = {
  selector: string
  store: RuntimeStore
  rowDeps: () => RepoWorktreeRowDeps
  validateSelector: (selector: string) => string | null
  matchWorktree: (
    selector: string,
    rows: ResolvedWorktree[],
    requiredHostId?: ExecutionHostId
  ) => ResolvedWorktree
  resolveWorktree: (selector: string) => Promise<ResolvedWorktree>
  requiredHostId?: ExecutionHostId
  /** Older RPC clients omit the host and pin the matching row before removal. */
  inferHost?: boolean
}

async function readExplicitRemovalCandidates(
  args: RemovalTargetReads,
  exact: RuntimeWorktreeRemovalTarget | null,
  matchPath: string | undefined
): Promise<ResolvedWorktree[]> {
  const { store, requiredHostId } = args
  const repoCounts = new Map<string, number>()
  const repos = store.getRepos().filter((repo) => {
    repoCounts.set(repo.id, (repoCounts.get(repo.id) ?? 0) + 1)
    return (
      (!exact || repo.id === exact.repoId) &&
      (requiredHostId === undefined || getRepoExecutionHostId(repo) === requiredHostId)
    )
  })
  const deps = { ...args.rowDeps(), rowMemo: undefined, claimLineagePrune: () => null }
  const runtimes = resolveLocalProjectRuntimesForRepos(store, repos)
  const identityKey = exact && worktreeIdentityKey(exact.id)
  const pathKey = matchPath === undefined ? undefined : normalizeRuntimePathForComparison(matchPath)
  // A path can sit outside its repo root. Search raw observations and project only matching rows.
  const byRepo = await Promise.all(
    repos.map(async (repo) => {
      const count = repoCounts.get(repo.id)!
      if (isFolderRepo(repo)) {
        if (pathKey !== undefined && normalizeRuntimePathForComparison(repo.path) !== pathKey) {
          return []
        }
        return projectRepoWorktreeRows(deps, repo, null, {}, count)
      }
      const scan = await scanRepoWorktreeRows(deps, repo, runtimes, count)
      const worktrees = scan.worktrees.filter(({ path }) =>
        exact
          ? worktreeIdentityKey(composeWorktreeId(repo.id, path)) === identityKey
          : normalizeRuntimePathForComparison(path) === pathKey
      )
      if (worktrees.length === 0) {
        return []
      }
      if (scan.ok) {
        adoptUnicodeVariantWorktreeMeta(store, repo, worktrees, { oneTarget: true })
      }
      const metaById: ReturnType<RuntimeStore['getAllWorktreeMeta']> = {}
      for (const { path } of worktrees) {
        const id = composeWorktreeId(repo.id, path)
        const meta = store.getWorktreeMeta(id)
        if (meta) {
          metaById[id] = meta
        }
      }
      return projectRepoWorktreeRows(deps, repo, { ...scan, worktrees }, metaById, count)
    })
  )
  return byRepo.flat()
}

export async function resolveRuntimeWorktreeRemovalTarget(
  args: RemovalTargetReads
): Promise<ResolvedRuntimeWorktreeRemovalTarget> {
  const { selector, store, requiredHostId } = args
  args.validateSelector(selector)
  const matchPath = selector.startsWith('path:')
    ? selector.slice(5)
    : isRuntimePathAbsolute(selector)
      ? selector
      : undefined
  const exact =
    matchPath === undefined && !/^(identity|branch|name|issue|folder):/.test(selector)
      ? parseExactWorktreeIdSelector(selector)
      : null
  if (selector.startsWith('id:') && !exact) {
    throw new Error('selector_not_found')
  }
  let worktree: ResolvedWorktree | undefined
  let target: RuntimeWorktreeRemovalTarget
  try {
    worktree =
      exact || matchPath !== undefined
        ? args.matchWorktree(
            exact && requiredHostId ? `id:${exact.id}` : selector,
            await readExplicitRemovalCandidates(args, exact, matchPath),
            requiredHostId
          )
        : await args.resolveWorktree(selector)
    target = { id: worktree.id, repoId: worktree.repoId, path: worktree.path }
  } catch (error) {
    const meta = exact ? store.getWorktreeMeta(exact.id) : undefined
    if (
      !(error instanceof Error) ||
      error.message !== 'selector_not_found' ||
      !exact ||
      !meta ||
      (requiredHostId !== undefined && meta.hostId !== requiredHostId)
    ) {
      throw error
    }
    target = exact
  }

  const pinnedHost = requiredHostId ?? (args.inferHost ? worktree?.hostId : undefined)
  const owner = resolveWorktreeRemovalRepoOwner(store, target.repoId, pinnedHost)
  if (owner.kind === 'ambiguous') {
    throw new Error(
      `Workspace identity is ambiguous across hosts: ${target.id}. Retry with an explicit host.`
    )
  }
  const repo = owner.kind === 'resolved' ? owner.repo : undefined
  const hostId = repo ? getRepoExecutionHostId(repo) : pinnedHost
  const meta = removalTargetMeta(store, target.id, hostId)
  const pushTarget = worktree?.pushTarget ?? meta?.pushTarget
  const instanceId = worktree?.instanceId ?? meta?.instanceId
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    assertWslMoveWorkspaceWritable(store, target.id)
  }
  const checkoutGuard =
    repo &&
    hostId === LOCAL_EXECUTION_HOST_ID &&
    !isFolderRepo(repo) &&
    !worktree?.isMainWorktree &&
    !areWorktreePathsEqual(repo.path, target.path)
      ? await captureAcceptedCheckoutGuard(
          target.path,
          getLocalProjectWorktreeGitOptions(store, repo)
        )
      : undefined
  return {
    ...target,
    repo,
    ...(hostId ? { hostId } : {}),
    ...(pushTarget ? { pushTarget } : {}),
    ...(instanceId ? { instanceId } : {}),
    ...(checkoutGuard ? { checkoutGuard } : {})
  }
}

function removalTargetMeta(store: RuntimeStore, id: string, hostId?: ExecutionHostId) {
  return hostId && store.getWorktreeMetaForHost
    ? readWorktreeMetaForHost(store, id, hostId)
    : store.getWorktreeMeta(id)
}

export function assertRuntimeWorktreeRemovalRepoUnchanged(
  store: RuntimeStore,
  { repo, hostId }: ResolvedRuntimeWorktreeRemovalTarget
): void {
  if (repo && hostId && store.getRepoForHost) {
    const current = store.getRepoForHost(repo.id, hostId)
    if (!current || repo.path !== current.path || repo.kind !== current.kind) {
      throw new Error('Project registration changed during worktree deletion. Retry deletion.')
    }
  }
}

export function assertRuntimeWorktreeRemovalInstanceUnchanged(
  store: RuntimeStore,
  target: ResolvedRuntimeWorktreeRemovalTarget
): void {
  if (
    target.instanceId !== undefined &&
    removalTargetMeta(store, target.id, target.hostId)?.instanceId !== target.instanceId
  ) {
    throw differentCheckoutAtPathError(target.path)
  }
}

export async function assertRuntimeWorktreeRemovalTargetUnchanged(
  store: RuntimeStore,
  target: ResolvedRuntimeWorktreeRemovalTarget
): Promise<void> {
  assertRuntimeWorktreeRemovalInstanceUnchanged(store, target)
  await target.checkoutGuard?.verify()
}
