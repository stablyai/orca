import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isNonFloatingWindowClaim,
  workspaceIdentityOf,
  type ClaimItemIdentity,
  type WindowOwnershipSnapshot,
  type WorkspaceWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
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

  const directOwnerByItemId = new Map<ClaimItemIdentity, string>()
  const nonFloatingClaimIdsByWindow = new Map<string, Set<ClaimItemIdentity>>()
  for (const entry of snapshot.claims) {
    if (!entry.windowKey || entry.windowKey === MAIN_WINDOW_KEY) {
      continue
    }
    const ids = new Set<ClaimItemIdentity>()
    for (const claim of entry.claims) {
      if (!isNonFloatingWindowClaim(claim)) {
        continue
      }
      const id = claimItemIdentity(claim)
      ids.add(id)
      if (!directOwnerByItemId.has(id)) {
        directOwnerByItemId.set(id, entry.windowKey)
      }
    }
    nonFloatingClaimIdsByWindow.set(entry.windowKey, ids)
  }

  const poppedDirectClaims: WorkspaceWindowClaim[] = []
  const directOwnerWindows = new Set<string>()
  for (const claim of eligibleClaims) {
    const owner = directOwnerByItemId.get(claimItemIdentity(claim))
    if (owner && owner !== MAIN_WINDOW_KEY) {
      poppedDirectClaims.push(claim)
      directOwnerWindows.add(owner)
    }
  }

  const allEligiblePopped = poppedDirectClaims.length === eligibleClaims.length
  let soleTargetWindowKey: string | null = null
  if (allEligiblePopped && directOwnerWindows.size === 1) {
    const onlyOwner = directOwnerWindows.values().next().value
    if (onlyOwner && onlyOwner !== thisWindowKey) {
      const windowIds = nonFloatingClaimIdsByWindow.get(onlyOwner)
      if (windowIds && windowIds.size === eligibleClaims.length) {
        soleTargetWindowKey = onlyOwner
      }
    }
  }

  return {
    eligibleClaims,
    poppedDirectClaims,
    allEligiblePopped,
    soleTargetWindowKey
  }
}
