import { randomUUID } from 'node:crypto'
import {
  assignWindowClaims,
  deduplicateBatchWorkspaceClaims,
  sharedParentWindowKeyOfClaims
} from '../../../shared/window-ownership/window-claim-batch-mutations'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  encodeWindowOwnershipPayload,
  isFloatingTerminalWindowClaim,
  workspaceIdentityOf,
  type BotWindowClaim,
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
import { commitOwnershipTransferSync } from './window-ownership-commit'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { quiesceAndCommitLoop } from './window-ownership-quiesce-loop'
import { waitForInitialRowsBounded } from './window-ownership-initial-rows'
import type { WindowOwnershipState } from './window-ownership-state'
import {
  initialViewForClaim,
  normalizeMembershipInput,
  validateWindowClaimRequest
} from './window-ownership-validation'

type BatchableClaim = WorkspaceWindowClaim | BotWindowClaim

function isBatchableClaim(claim: WindowClaim): claim is BatchableClaim {
  return (
    claim.kind === 'bot' || (claim.kind === 'workspace' && !isFloatingTerminalWindowClaim(claim))
  )
}

function workspacesAffectedByBatch(
  diff: WorkspaceOwnerDiff,
  claims: readonly BatchableClaim[],
  evicted: readonly BatchableClaim[]
): WorkspaceIdentity[] {
  const set = new Set<WorkspaceIdentity>(diff.changes.map((c) => c.workspace))
  for (const claim of [...claims, ...evicted]) {
    set.add(
      claim.kind === 'workspace'
        ? workspaceIdentityOf(claim.hostId, claim.workspaceKey)
        : workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)
    )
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

/** Open one secondary window holding a homogeneous batch of workspace or bot claims in a single atomic commit. */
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

  let expectedKind: 'workspace' | 'bot' | null = null
  const validatedClaims: BatchableClaim[] = []
  let firstRefusal: ClaimRefusalCode | null = null
  for (const item of items) {
    const checked = validateWindowClaimRequest(state.claimsByWindow, ports, item, target)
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

  const isNewWindow = target === 'new-window'
  const targetWindowKey = isNewWindow ? randomUUID() : target.windowKey
  const initialResolved = resolveBatchClaims(ports, validatedClaims)
  if (initialResolved.claims.length === 0) {
    return { ok: false, code: 'item_not_found' }
  }
  const previewMutation = assignWindowClaims(
    state.currentWindowClaims(),
    targetWindowKey,
    initialResolved.claims,
    initialResolved.evicted
  )
  const preview = state.planMutation(ports, previewMutation.windows)
  const initialWorkspaces = workspacesAffectedByBatch(
    preview.diff,
    initialResolved.claims,
    initialResolved.evicted
  )
  if (initialWorkspaces.some((ws) => state.isTransferring(ws))) {
    return { ok: false, code: 'busy' }
  }
  const locked = new Set<WorkspaceIdentity>(initialWorkspaces)
  state.lockWorkspaces(locked)

  let createdWindow = false
  try {
    if (isNewWindow) {
      const primaryClaim = initialResolved.claims[0]
      const initialView = initialViewForClaim(primaryClaim, preview.diff, targetWindowKey)
      const parentWindowKey = sharedParentWindowKeyOfClaims(
        initialResolved.claims,
        state.currentWindowClaims(),
        preview.roots,
        targetWindowKey
      )
      const pendingPayload = encodeWindowOwnershipPayload({
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims: initialResolved.claims,
        view: initialView
      })
      ports.persistence.setWindowPayload(targetWindowKey, pendingPayload, { parentWindowKey })
      const opened = await Promise.resolve(
        ports.windows.openWindow({
          kind: primaryClaim.kind,
          windowKey: targetWindowKey,
          primaryClaim,
          claims: initialResolved.claims,
          ...(opts.bounds !== undefined ? { bounds: opts.bounds } : {})
        })
      )
      if (!opened) {
        ports.persistence.clearWindowPayload(targetWindowKey)
        return { ok: false, code: 'target_failed' }
      }
      createdWindow = true
      const ready = await ports.windows.waitUntilReady(targetWindowKey, targetReadyTimeoutMs)
      if (!ready) {
        ports.persistence.clearWindowPayload(targetWindowKey)
        ports.windows.destroyWindow(targetWindowKey)
        return { ok: false, code: 'target_failed' }
      }
    } else if (!ports.windows.isReady(targetWindowKey)) {
      const ready = await ports.windows.waitUntilReady(targetWindowKey, targetReadyTimeoutMs)
      if (!ready) {
        return { ok: false, code: 'target_failed' }
      }
    }

    const liveResolved = resolveBatchClaims(ports, validatedClaims)
    const quiesceMutation = assignWindowClaims(
      state.currentWindowClaims(),
      targetWindowKey,
      liveResolved.claims,
      liveResolved.evicted
    )
    const quiescePlan = state.planMutation(ports, quiesceMutation.windows)
    for (const ws of workspacesAffectedByBatch(
      quiescePlan.diff,
      liveResolved.claims,
      liveResolved.evicted
    )) {
      if (!locked.has(ws)) {
        if (state.isTransferring(ws)) {
          if (createdWindow) {
            ports.persistence.clearWindowPayload(targetWindowKey)
            ports.windows.destroyWindow(targetWindowKey)
          }
          return { ok: false, code: 'busy' }
        }
        locked.add(ws)
        state.lockWorkspaces([ws])
      }
    }

    const committed = await quiesceAndCommitLoop({
      state,
      ports,
      initialChanges: quiescePlan.diff.changes,
      locked,
      quiesceTimeoutMs,
      targetWindowKey,
      commit: ({ heldInputByPty, deliveredHeldPtys, quiescedWorkspacesBySource, allowReQuiesce }) =>
        commitOwnershipTransferSync({
          state,
          ports,
          mutate: (current) => {
            const commitResolved = resolveBatchClaims(ports, validatedClaims)
            return assignWindowClaims(
              current,
              targetWindowKey,
              commitResolved.claims,
              commitResolved.evicted
            )
          },
          heldInputByPty,
          deliveredHeldPtys,
          reason: 'claim',
          requiredLiveTargetWindowKey: targetWindowKey,
          resolveTargetView:
            isNewWindow || opts.select === true
              ? (diff) => ({
                  windowKey: targetWindowKey,
                  view: initialViewForClaim(liveResolved.claims[0], diff, targetWindowKey)
                })
              : undefined,
          quiescedWorkspacesBySource,
          allowReQuiesce
        })
    })

    if (!committed.ok) {
      if (createdWindow) {
        ports.persistence.clearWindowPayload(targetWindowKey)
        ports.windows.destroyWindow(targetWindowKey)
      }
      return committed
    }

    if (!state.frozenForQuit) {
      ports.windows.focusWindow(targetWindowKey, opts.cause === 'user' ? 'focus' : 'show-inactive')
    }
    return { ok: true, windowKey: targetWindowKey }
  } finally {
    state.unlockWorkspaces(locked)
  }
}
