import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import {
  isCurrentWorktreeCatalogObservation,
  type peekWorktreeCatalog
} from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { withoutInFlightWorktreeCreates } from '../../../workspaces/creation/worktree-create-in-flight'
import {
  explicitCheckoutOf,
  findLocalCheckoutOwner,
  repoLinksCheckout
} from './local-checkout-owner'
import { createLocalAdminFingerprintVerifier } from './repo-worktree-admin-fingerprint'
import { runtimePathsEqual } from './runtime-worktree-path-identity'

/** `git worktree add` outside Orca invalidates nothing, so reusable rows can miss a real checkout.
 * Marks such rows outdated and returns the local worktree id to read again; null when the miss stands. */
export async function outdateRowsMissingCheckout(args: {
  selector: string
  requiredHostId: ExecutionHostId | undefined
  repos: readonly Repo[]
  peek: (repo: Repo) => ReturnType<typeof peekWorktreeCatalog>
  onOutdated: () => void
}): Promise<string | null> {
  const checkout = explicitCheckoutOf(args.selector)
  if (!checkout || (args.requiredHostId ?? LOCAL_EXECUTION_HOST_ID) !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const repo = await findLocalCheckoutOwner(checkout, args.repos)
  // Listings hide a checkout Orca is still creating, however fresh the rows are.
  if (!repo || withoutInFlightWorktreeCreates(repo.id, [checkout]).length === 0) {
    return null
  }
  const known = args.peek(repo)
  if (!known?.current || known.latestScanFailed) {
    return null
  }
  const { observation } = known
  if (observation.outcome.kind !== 'rows') {
    return null
  }
  const worktreeId = composeWorktreeId(repo.id, checkout.path)
  // A concurrent lookup may already have refreshed the rows this one missed.
  if (observation.outcome.worktrees.some((row) => runtimePathsEqual(row.path, checkout.path))) {
    return worktreeId
  }
  if (!observation.adminFingerprint || !(await repoLinksCheckout(repo, checkout.path))) {
    return null
  }
  const probed = await createLocalAdminFingerprintVerifier(repo, observation).probe({ fresh: true })
  if (
    probed === 'timeout' ||
    probed.fingerprint === null ||
    probed.fingerprint === observation.adminFingerprint
  ) {
    return null
  }
  // Concurrent misses share one rescan: rows already replaced or marked are left alone.
  if (observation.outdatedAt === undefined && isCurrentWorktreeCatalogObservation(observation)) {
    observation.outdatedAt = Date.now()
    args.onOutdated()
  }
  return worktreeId
}
