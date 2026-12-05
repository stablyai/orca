import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  parseExactWorktreeIdSelector,
  worktreeRemovalTargetHost,
  type RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { isRuntimePathAbsolute } from '../../../../shared/file-access/cross-platform-path'
import { differentCheckoutAtPathError } from '../../../../shared/worktree/removal/removal'
import { worktreeLineageRevision } from '../../../ipc/worktrees/metadata/worktree-lineage-revision'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  captureAcceptedCheckoutGuard,
  type AcceptedCheckoutGuard
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { getWorktreeScanMutationRevision } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type { RepoWorktreeRowDeps } from '../catalog/repo-worktree-row-resolution'
import type {
  ScopedRemovalLineage,
  ScopedWorktreeOwner
} from '../catalog/scoped-worktree-row-resolution'
import {
  resolveWorktreeRemovalMetadata,
  resolveWorktreeRemovalRepoOwner,
  selectWorktreeRemovalOwner,
  type WorktreeRemovalRepoOwner
} from '../../../workspaces/removal/worktree-removal-repo-owner'
import { readExplicitRemovalCandidates } from './explicit-worktree-removal-candidates'

export type ResolveWorktreeRemovalTargetOptions = {
  validateSelection?: (target: RuntimeWorktreeRemovalTarget) => void
  skipCheckoutGuard?: boolean
}

type RemovalSelection = ResolveWorktreeRemovalTargetOptions & {
  selector: string
  store: RuntimeStore | null
  rowDeps: () => RepoWorktreeRowDeps
  validateSelector: (selector: string) => string | null
  matchWorktree: (
    selector: string,
    rows: ResolvedWorktree[],
    requiredHostId?: ExecutionHostId
  ) => ResolvedWorktree
  resolveWorktree: (
    selector: string,
    hostId?: ExecutionHostId,
    skipScoped?: boolean
  ) => Promise<ResolvedWorktree>
  resolveExplicitWorktreeIdScoped: (
    worktreeId: string,
    hostId?: ExecutionHostId,
    deferRemovalLineage?: ScopedRemovalLineage,
    owner?: ScopedWorktreeOwner
  ) => Promise<ResolvedWorktree | null>
  requiredHostId?: ExecutionHostId
  guard?: { deferLineage: ScopedRemovalLineage; catalogGeneration: () => number }
}

function readOwner(
  store: RuntimeStore | null,
  repoId: string,
  hostId?: ExecutionHostId
): WorktreeRemovalRepoOwner {
  return store ? resolveWorktreeRemovalRepoOwner(store, repoId, hostId) : { kind: 'missing' }
}

async function resolveSelectedWorktree(
  args: RemovalSelection
): Promise<RuntimeWorktreeRemovalTarget> {
  const { selector, store, guard, requiredHostId } = args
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
  let owner = exact ? readOwner(store, exact.repoId, requiredHostId) : undefined
  if (requiredHostId && owner?.kind === 'ambiguous') {
    throw new Error('selector_ambiguous')
  }
  try {
    let worktree: ResolvedWorktree | null
    if (exact && owner?.kind === 'resolved' && guard) {
      worktree = await args.resolveExplicitWorktreeIdScoped(
        exact.id,
        getRepoExecutionHostId(owner.repo),
        guard.deferLineage,
        owner
      )
    } else if (store && (exact || matchPath !== undefined)) {
      const candidates = await readExplicitRemovalCandidates({
        store,
        rowDeps: args.rowDeps,
        exact,
        matchPath,
        scopedOwner: owner,
        requiredHostId,
        stampForGuard: Boolean(guard)
      })
      const matched = args.matchWorktree(
        exact && requiredHostId ? `id:${exact.id}` : selector,
        candidates,
        requiredHostId
      )
      worktree = matched
      const hostId = matched.hostId ?? requiredHostId
      owner =
        owner?.kind === 'ambiguous'
          ? selectWorktreeRemovalOwner(owner.owners, hostId)
          : (owner ?? readOwner(store, matched.repoId, hostId))
      if (guard) {
        if (!hostId) {
          throw new Error('worktree.rm could not resolve the workspace host')
        }
        const resolvedOwner = owner
        guard.deferLineage(() =>
          resolvedOwner.kind === 'resolved'
            ? args.resolveExplicitWorktreeIdScoped(matched.id, hostId, undefined, resolvedOwner)
            : Promise.resolve(null)
        )
      }
    } else {
      worktree = await resolveCatalogWorktree(args, owner, (resolved) => {
        owner = resolved
      })
    }
    if (!worktree) {
      throw new Error('selector_not_found')
    }
    return {
      id: worktree.id,
      repoId: worktree.repoId,
      path: worktree.path,
      owner,
      instanceId: worktree.instanceId,
      registered: worktree,
      ...(worktree.pushTarget ? { pushTarget: worktree.pushTarget } : {})
    }
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'selector_not_found') {
      throw error
    }
    const meta = exact ? store?.getWorktreeMeta(exact.id) : undefined
    if (!exact || !meta || (requiredHostId !== undefined && meta.hostId !== requiredHostId)) {
      throw error
    }
    return {
      ...exact,
      owner: owner ?? readOwner(store, exact.repoId, requiredHostId),
      instanceId: meta.instanceId,
      ...(meta.pushTarget ? { pushTarget: meta.pushTarget } : {})
    }
  }
}

async function resolveCatalogWorktree(
  args: RemovalSelection,
  scopedOwner: WorktreeRemovalRepoOwner | undefined,
  setOwner: (owner: WorktreeRemovalRepoOwner) => void
): Promise<ResolvedWorktree> {
  const { selector, store, guard, requiredHostId } = args
  const generation = guard?.catalogGeneration()
  const inventoryRevision = getWorktreeScanMutationRevision()
  const lineageRevision = guard && store && worktreeLineageRevision(store)
  const worktree = await args.resolveWorktree(selector, requiredHostId, scopedOwner !== undefined)
  const hostId = worktree.hostId ?? requiredHostId
  const owner =
    scopedOwner?.kind === 'ambiguous'
      ? selectWorktreeRemovalOwner(scopedOwner.owners, hostId)
      : (scopedOwner ?? readOwner(store, worktree.repoId, hostId))
  setOwner(owner)
  if (!guard) {
    return worktree
  }
  if (!hostId) {
    throw new Error('worktree.rm could not resolve the workspace host')
  }
  // The catalog already projected this checkout. Refresh only its scoped row if inventory or lineage changed.
  guard.deferLineage(async () =>
    generation === guard.catalogGeneration() &&
    inventoryRevision === getWorktreeScanMutationRevision() &&
    lineageRevision === (store && worktreeLineageRevision(store))
      ? worktree
      : owner.kind === 'resolved'
        ? args.resolveExplicitWorktreeIdScoped(worktree.id, hostId, undefined, owner)
        : null
  )
  return worktree
}

export async function captureCheckoutGuardForRemovalTarget(
  store: RuntimeStore | null,
  target: RuntimeWorktreeRemovalTarget,
  requiredHostId?: ExecutionHostId
): Promise<AcceptedCheckoutGuard | undefined> {
  if (!store) {
    return undefined
  }
  const repo = target.owner?.kind === 'resolved' ? target.owner.repo : undefined
  const hostId = worktreeRemovalTargetHost(target, requiredHostId)
  if (
    !repo ||
    hostId !== LOCAL_EXECUTION_HOST_ID ||
    getRepoExecutionHostId(repo) !== hostId ||
    isFolderRepo(repo) ||
    target.registered?.git.isMainWorktree ||
    areWorktreePathsEqual(repo.path, target.path)
  ) {
    return undefined
  }
  return captureAcceptedCheckoutGuard(target.path, getLocalProjectWorktreeGitOptions(store, repo))
}

export async function resolveRuntimeWorktreeRemovalTarget(
  args: RemovalSelection
): Promise<RuntimeWorktreeRemovalTarget> {
  const target = await resolveSelectedWorktree(args)
  // Reject caller conflicts before touching the checkout filesystem (e.g. a stopped WSL distro).
  args.validateSelection?.(target)
  if (args.skipCheckoutGuard) {
    return target
  }
  const checkoutGuard = await captureCheckoutGuardForRemovalTarget(
    args.store,
    target,
    args.requiredHostId
  )
  return checkoutGuard ? { ...target, checkoutGuard } : target
}

function removalTargetMeta(store: RuntimeStore, id: string, hostId?: ExecutionHostId) {
  return hostId && store.peekWorktreeMetaForHost
    ? store.peekWorktreeMetaForHost(id, hostId)
    : hostId && store.getWorktreeMetaForHost
      ? readWorktreeMetaForHost(store, id, hostId)
      : store.getWorktreeMeta(id)
}

export function assertRuntimeWorktreeRemovalRepoUnchanged(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget
): void {
  const repo = target.owner?.kind === 'resolved' ? target.owner.repo : undefined
  if (!repo || !store.getRepoForHost) {
    return
  }
  const current = store.getRepoForHost(repo.id, getRepoExecutionHostId(repo))
  if (!current || repo.path !== current.path || isFolderRepo(repo) !== isFolderRepo(current)) {
    throw new Error('Project registration changed during worktree deletion. Retry deletion.')
  }
}

export function assertRuntimeWorktreeRemovalInstanceUnchanged(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget
): void {
  const hostId = worktreeRemovalTargetHost(target)
  if (
    target.instanceId !== undefined &&
    removalTargetMeta(store, target.id, hostId)?.instanceId !== target.instanceId
  ) {
    throw differentCheckoutAtPathError(target.path)
  }
}

export async function assertRuntimeWorktreeRemovalTargetUnchanged(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget
): Promise<void> {
  assertRuntimeWorktreeRemovalInstanceUnchanged(store, target)
  await target.checkoutGuard?.verify()
}

/** Cleanup and approved nested deletion already selected these rows before asking to remove them. */
export function worktreeRemovalTargetFromKnownCheckout(
  store: RuntimeStore,
  target: Pick<RuntimeWorktreeRemovalTarget, 'id' | 'repoId' | 'path'>,
  owner: WorktreeRemovalRepoOwner | undefined,
  hostId: ExecutionHostId
): RuntimeWorktreeRemovalTarget {
  const meta = resolveWorktreeRemovalMetadata(
    store,
    target.repoId,
    target.id,
    hostId,
    owner?.kind === 'resolved' ? owner.ownerCount : undefined
  )
  return { ...target, owner, instanceId: meta?.instanceId, pushTarget: meta?.pushTarget }
}
