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
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  captureAcceptedCheckoutGuard,
  type AcceptedCheckoutGuard
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { failedWorktreeRemovals } from '../../../workspaces/removal/worktree-removal-table'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type { RepoWorktreeRowDeps } from '../catalog/repo-worktree-row-resolution'
import {
  resolveWorktreeRemovalMetadata,
  resolveWorktreeRemovalRepoOwner,
  selectWorktreeRemovalOwner,
  type WorktreeRemovalRepoOwner
} from '../../../workspaces/removal/worktree-removal-repo-owner'
import { matchTypedOrRealPath } from '../catalog/local-checkout-owner'
import { readExplicitRemovalCandidates } from './explicit-worktree-removal-candidates'
import { assertWorktreeRemovalOnline } from '../../../workspaces/removal/local-worktree-removal-admission'
import {
  WORKSPACE_SELECTOR_NOT_FOUND,
  isWorkspaceSelectorNotFound
} from '../catalog/workspace-selector-candidates'

export type ResolveWorktreeRemovalTargetOptions = {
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
  resolveWorktree: (selector: string, hostId?: ExecutionHostId) => Promise<ResolvedWorktree>
  requiredHostId?: ExecutionHostId
}

async function resolveSelectedWorktree(
  args: RemovalSelection
): Promise<RuntimeWorktreeRemovalTarget> {
  const { selector, store, requiredHostId } = args
  const readOwner = (repoId: string, hostId?: ExecutionHostId): WorktreeRemovalRepoOwner =>
    store ? resolveWorktreeRemovalRepoOwner(store, repoId, hostId) : { kind: 'missing' }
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
    throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
  }
  let owner = exact ? readOwner(exact.repoId, requiredHostId) : undefined
  if (requiredHostId && owner?.kind === 'ambiguous') {
    throw new Error('selector_ambiguous')
  }
  try {
    const worktree =
      store && (exact || matchPath !== undefined)
        ? args.matchWorktree(
            exact && requiredHostId ? `id:${exact.id}` : selector,
            await readExplicitRemovalCandidates({
              store,
              rowDeps: args.rowDeps,
              exact,
              matchPath,
              scopedOwner: owner,
              requiredHostId
            }),
            requiredHostId
          )
        : await args.resolveWorktree(selector, requiredHostId)
    const hostId = worktree.hostId ?? requiredHostId
    owner =
      owner?.kind === 'ambiguous'
        ? selectWorktreeRemovalOwner(owner.owners, hostId)
        : (owner ?? readOwner(worktree.repoId, hostId))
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
    if (!isWorkspaceSelectorNotFound(error)) {
      throw error
    }
    const meta = exact && store ? removalTargetMeta(store, exact.id, requiredHostId) : undefined
    if (!exact || !meta || (requiredHostId !== undefined && meta.hostId !== requiredHostId)) {
      throw error
    }
    return {
      ...exact,
      owner: owner ?? readOwner(exact.repoId, requiredHostId),
      instanceId: meta.instanceId,
      ...(meta.pushTarget ? { pushTarget: meta.pushTarget } : {})
    }
  }
}

export async function captureCheckoutGuardForRemovalTarget(
  store: RuntimeStore | null,
  target: RuntimeWorktreeRemovalTarget,
  requiredHostId?: ExecutionHostId,
  allowTrashOnlyBypass = false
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
    areWorktreePathsEqual(repo.path, target.path) ||
    (allowTrashOnlyBypass && Boolean(failedWorktreeRemovals.get(target.id)?.trashPath))
  ) {
    return undefined
  }
  // The guard reads the checkout's marker; an offline workspace's files are never read, which could start its distro.
  assertWorktreeRemovalOnline(repo, target.path)
  return captureAcceptedCheckoutGuard(target.path, {
    ...getLocalProjectWorktreeGitOptions(store, repo),
    recognizeAnnexLink: Boolean(target.registered)
  })
}

export async function resolveRuntimeWorktreeRemovalTarget(
  args: RemovalSelection
): Promise<RuntimeWorktreeRemovalTarget> {
  const target = await matchTypedOrRealPath(
    args.store,
    args.selector,
    args.requiredHostId,
    (selector, requiredHostId) => resolveSelectedWorktree({ ...args, selector, requiredHostId })
  )
  if (args.skipCheckoutGuard) {
    return target
  }
  const guard = await captureCheckoutGuardForRemovalTarget(
    args.store,
    target,
    args.requiredHostId,
    !target.registered
  )
  return guard ? { ...target, checkoutGuard: guard } : target
}

function removalTargetMeta(store: RuntimeStore, id: string, hostId?: ExecutionHostId) {
  return hostId ? store.peekWorktreeMetaForHost(id, hostId) : store.getWorktreeMeta(id)
}

export function assertRuntimeWorktreeRemovalRepoUnchanged(
  store: RuntimeStore,
  target: RuntimeWorktreeRemovalTarget
): void {
  const repo = target.owner?.kind === 'resolved' ? target.owner.repo : undefined
  if (!repo) {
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

/** Approved nested deletion already selected these rows before asking to remove them. */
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
