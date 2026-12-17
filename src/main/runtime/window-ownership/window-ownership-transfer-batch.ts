import {
  assignWindowClaims,
  deduplicateBatchWorkspaceClaims,
  sharedParentWindowKeyOfClaims
} from '../../../shared/window-ownership/window-claim-batch-mutations'
import {
  isFloatingTerminalWindowClaim,
  workspaceIdentityOf,
  type BotWindowClaim,
  type ProjectWindowClaim,
  type WindowClaim,
  type WorkspaceIdentity,
  type WorkspaceWindowClaim
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceOwnerDiff } from '../../../shared/window-ownership/window-owner-resolution'
import type {
  ClaimOptions,
  ClaimRefusalCode,
  ClaimResult,
  ClaimTarget
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { waitForInitialRowsBounded } from './window-ownership-initial-rows'
import type { WindowOwnershipState } from './window-ownership-state'
import { transferClaimsToWindow } from './window-ownership-transfer'
import { normalizeMembershipInput, validateWindowClaimRequest } from './window-ownership-validation'

type BatchableClaim = WorkspaceWindowClaim | BotWindowClaim | ProjectWindowClaim

function isBatchableClaim(claim: WindowClaim): claim is BatchableClaim {
  return (
    claim.kind === 'bot' ||
    claim.kind === 'project' ||
    (claim.kind === 'workspace' && !isFloatingTerminalWindowClaim(claim))
  )
}

function workspacesAffectedByBatch(
  diff: WorkspaceOwnerDiff,
  claims: readonly BatchableClaim[],
  evicted: readonly BatchableClaim[]
): WorkspaceIdentity[] {
  const set = new Set<WorkspaceIdentity>(diff.changes.map((c) => c.workspace))
  for (const claim of [...claims, ...evicted]) {
    if (claim.kind === 'workspace') {
      set.add(workspaceIdentityOf(claim.hostId, claim.workspaceKey))
    } else if (claim.kind === 'bot') {
      set.add(workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey))
    }
  }
  return [...set]
}

function resolveBatchClaims(
  ports: WindowOwnershipPorts,
  claims: readonly BatchableClaim[]
): { readonly claims: readonly BatchableClaim[]; readonly evicted: readonly BatchableClaim[] } {
  if (claims[0]?.kind === 'workspace') {
    const wsClaims = claims.filter((c): c is WorkspaceWindowClaim => c.kind === 'workspace')
    const { membershipInput } = normalizeMembershipInput(ports.catalog.getMembershipInput())
    const deduped = deduplicateBatchWorkspaceClaims(wsClaims, membershipInput)
    return { claims: deduped.claims, evicted: deduped.evictedClaims }
  }
  return { claims, evicted: [] }
}

/** Open one secondary window holding a homogeneous batch of workspace, bot or project claims in a single atomic commit. */
export async function executeWindowClaimBatch(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly items: readonly WindowClaim[]
  readonly target: ClaimTarget
  readonly opts: ClaimOptions
  readonly targetReadyTimeoutMs: number
  readonly quiesceTimeoutMs: number
  readonly initialRowsWaitTimeoutMs?: number
}): Promise<ClaimResult> {
  const { state, ports, items, target, opts, targetReadyTimeoutMs, quiesceTimeoutMs } = params
  if (items.length === 0) {
    return { ok: false, code: 'item_not_found' }
  }
  if (params.initialRowsWaitTimeoutMs !== undefined) {
    await waitForInitialRowsBounded(ports, params.initialRowsWaitTimeoutMs)
  }

  let expectedKind: BatchableClaim['kind'] | null = null
  const validatedClaims: BatchableClaim[] = []
  let firstRefusal: ClaimRefusalCode | null = null
  const findWorkspaceRow = ports.catalog.createWorkspaceRowLookup?.()
  for (const item of items) {
    const checked = validateWindowClaimRequest(
      state.claimsByWindow,
      ports,
      item,
      target,
      findWorkspaceRow
    )
    if (!checked.ok) {
      firstRefusal ??= checked.code
      continue
    }
    if (!isBatchableClaim(checked.claim)) {
      return { ok: false, code: 'invalid_target' }
    }
    if (expectedKind === null) {
      expectedKind = checked.claim.kind
    } else if (expectedKind !== checked.claim.kind) {
      return { ok: false, code: 'invalid_target' }
    }
    validatedClaims.push(checked.claim)
  }
  if (validatedClaims.length === 0 || expectedKind === null) {
    return { ok: false, code: firstRefusal ?? 'item_not_found' }
  }

  return transferClaimsToWindow({
    state,
    ports,
    target,
    opts,
    targetReadyTimeoutMs,
    quiesceTimeoutMs,
    plan: (targetWindowKey) => {
      const { claims, evicted } = resolveBatchClaims(ports, validatedClaims)
      return {
        claims,
        retryItems: validatedClaims,
        mutate: (current) => assignWindowClaims(current, targetWindowKey, claims, evicted),
        workspacesIn: (diff) => workspacesAffectedByBatch(diff, claims, evicted),
        parentWindowKey: (windows, roots) =>
          sharedParentWindowKeyOfClaims(claims, windows, roots, targetWindowKey)
      }
    }
  })
}
