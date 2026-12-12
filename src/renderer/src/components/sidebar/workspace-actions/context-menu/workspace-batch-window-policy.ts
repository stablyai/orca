import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  claimItemIdentity,
  workspaceIdentityOf,
  type ClaimItemIdentity,
  type WindowOwnershipSnapshot,
  type WorkspaceWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
import { poppedBatchClaims } from '../../../../../../shared/window-ownership/window-claim-batch-mutations'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import type { Worktree } from '../../../../../../shared/worktree/types'

export type WorkspaceBatchWindowMenuPlan = {
  readonly eligibleClaims: readonly WorkspaceWindowClaim[]
  readonly poppedDirectClaims: readonly WorkspaceWindowClaim[]
  readonly allEligiblePopped: boolean
  /** Non-null when all eligible items are already the exact sole non-floating contents of one other window. */
  readonly soleTargetWindowKey: string | null
}

/** Resolve bulk window actions (Open N in New Window, Show Window, Move Back) for selected workspaces. */
export function resolveWorkspaceBatchWindowMenuPlan(args: {
  readonly worktrees: readonly Worktree[]
  readonly repoMap: ReadonlyMap<string, Repo>
  readonly defaultHostId: ExecutionHostId
  readonly snapshot: WindowOwnershipSnapshot
  readonly thisWindowKey: string
  readonly botHomeIdentities?: ReadonlySet<string>
}): WorkspaceBatchWindowMenuPlan {
  const { worktrees, repoMap, defaultHostId, snapshot, thisWindowKey, botHomeIdentities } = args
  const eligibleClaims: WorkspaceWindowClaim[] = []
  const seen = new Set<ClaimItemIdentity>()

  for (const worktree of worktrees) {
    if (worktree.isArchived || worktree.id === FLOATING_TERMINAL_WORKTREE_ID) {
      continue
    }
    const hostId = getWorktreeExecutionHostId(worktree, repoMap.get(worktree.repoId), defaultHostId)
    const wsId = workspaceIdentityOf(hostId, worktree.id)
    if (botHomeIdentities?.has(wsId)) {
      continue
    }
    const claim: WorkspaceWindowClaim = {
      kind: 'workspace',
      hostId,
      workspaceKey: worktree.id,
      ...(worktree.instanceId ? { instanceId: worktree.instanceId } : {})
    }
    const itemId = claimItemIdentity(claim)
    if (seen.has(itemId)) {
      continue
    }
    seen.add(itemId)
    eligibleClaims.push(claim)
  }

  if (eligibleClaims.length === 0) {
    return {
      eligibleClaims,
      poppedDirectClaims: [],
      allEligiblePopped: false,
      soleTargetWindowKey: null
    }
  }

  return { eligibleClaims, ...poppedBatchClaims(snapshot, eligibleClaims, thisWindowKey) }
}
