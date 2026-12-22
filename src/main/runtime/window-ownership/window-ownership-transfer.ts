import { randomUUID } from 'node:crypto'
import {
  assignWindowClaim,
  type WindowClaimMutationResult
} from '../../../shared/window-ownership/window-claim-mutations'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  encodeWindowOwnershipPayload,
  isFloatingTerminalWindowClaim,
  persistedKindForWindowClaims,
  type WindowClaim,
  type WindowClaims,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceMembershipRoots } from '../../../shared/window-ownership/project-membership-roots'
import {
  parentWindowKeyOfClaim,
  type WorkspaceOwnerDiff
} from '../../../shared/window-ownership/window-owner-resolution'
import type {
  ClaimOptions,
  ClaimRefusalCode,
  ClaimResult,
  ClaimTarget
} from '../../../shared/window-ownership/window-ownership-contracts'
import { commitOwnershipTransferSync, type CommitMutationFn } from './window-ownership-commit'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { quiesceAndCommitLoop } from './window-ownership-quiesce-loop'
import type { WindowGroupOwnership } from './window-group-service'
import { waitForInitialRowsBounded } from './window-ownership-initial-rows'
import type { WindowOwnershipState } from './window-ownership-state'
import {
  currentOwnerOfClaim,
  initialViewForClaim,
  type ClaimableWindowClaim,
  validateWindowClaimRequest,
  workspaceRefForClaim,
  workspacesInDiff
} from './window-ownership-validation'

export { executeClaimMutationReconcile } from './window-ownership-reconcile-commit'
export { currentOwnerOfClaim }

export async function executeWindowClaim(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly item: WindowClaim
  readonly target: ClaimTarget
  readonly opts: ClaimOptions
  readonly targetReadyTimeoutMs: number
  readonly quiesceTimeoutMs: number
  readonly groups?: WindowGroupOwnership
  readonly initialRowsWaitTimeoutMs?: number
}): Promise<ClaimResult> {
  const { state, ports, item, target, opts, targetReadyTimeoutMs, quiesceTimeoutMs } = params
  if (item.kind === 'group' && params.groups) {
    return params.groups.claimGroup(item, target, opts)
  }
  if (
    (item.kind === 'project' ||
      item.kind === 'bot' ||
      (item.kind === 'workspace' && !isFloatingTerminalWindowClaim(item))) &&
    params.initialRowsWaitTimeoutMs !== undefined
  ) {
    await waitForInitialRowsBounded(ports, params.initialRowsWaitTimeoutMs)
  }
  const validated = validateWindowClaimRequest(
    state.claimsByWindow,
    ports,
    item,
    target,
    undefined,
    state.closingWindows
  )
  if (!validated.ok) {
    return validated
  }
  const { claim } = validated
  if (
    opts.sourceWindowKey !== undefined &&
    currentOwnerOfClaim(state, claim) !== opts.sourceWindowKey
  ) {
    return { ok: false, code: 'invalid_target' }
  }

  const existingOwner = state.claimByItem.get(claimItemIdentity(claim))
  if (target !== 'new-window' && existingOwner === target.windowKey) {
    if (opts.select !== false) {
      const ref = workspaceRefForClaim(claim)
      if (ref) {
        ports.windows.selectWorkspace?.(
          target.windowKey,
          ref,
          claim.kind === 'bot' ? { providesInitialSurface: true } : undefined
        )
      }
    }
    if (!state.frozenForQuit) {
      ports.windows.focusWindow(target.windowKey, opts.cause === 'user' ? 'focus' : 'show-inactive')
    }
    return { ok: true, windowKey: target.windowKey }
  }

  return transferClaimsToWindow({
    state,
    ports,
    target,
    opts,
    targetReadyTimeoutMs,
    quiesceTimeoutMs,
    validateCommit: () => {
      const rechecked = validateWindowClaimRequest(
        state.claimsByWindow,
        ports,
        claim,
        target,
        undefined,
        state.closingWindows
      )
      if (!rechecked.ok) {
        return rechecked.code
      }
      if (
        opts.sourceWindowKey !== undefined &&
        currentOwnerOfClaim(state, rechecked.claim) !== opts.sourceWindowKey
      ) {
        return 'invalid_target'
      }
      return null
    },
    plan: (targetWindowKey) => ({
      claims: [claim],
      mutate: (current) => assignWindowClaim(current, targetWindowKey, claim),
      workspacesIn: (diff) => workspacesInDiff(diff, claim),
      parentWindowKey: (windows, roots) =>
        parentWindowKeyOfClaim(claim, windows, roots, targetWindowKey)
    })
  })
}

/** What a claim transfer assigns to its target window; re-planned after each await since rows may change. */
export type ClaimTransferPlan = {
  /** The first claim picks the window kind and its initial view. */
  readonly claims: readonly ClaimableWindowClaim[]
  readonly mutate: CommitMutationFn
  readonly workspacesIn: (diff: WorkspaceOwnerDiff) => WorkspaceIdentity[]
  readonly parentWindowKey: (
    windows: readonly WindowClaims[],
    roots: WorkspaceMembershipRoots
  ) => string | undefined
}

/** Open or reuse the target window, quiesce the sources, and commit the claims atomically. */
export async function transferClaimsToWindow(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly target: ClaimTarget
  readonly opts: ClaimOptions
  readonly targetReadyTimeoutMs: number
  readonly quiesceTimeoutMs: number
  readonly validateCommit?: (
    mutation: WindowClaimMutationResult,
    plan: ReturnType<WindowOwnershipState['planMutation']>
  ) => ClaimRefusalCode | null
  readonly plan: (targetWindowKey: string) => ClaimTransferPlan
}): Promise<ClaimResult> {
  const { state, ports, target, opts, targetReadyTimeoutMs, quiesceTimeoutMs } = params
  const isNewWindow = target === 'new-window'
  const targetWindowKey = isNewWindow ? randomUUID() : target.windowKey
  const planFromLiveState = () => {
    const plan = params.plan(targetWindowKey)
    const mutation = plan.mutate(state.currentWindowClaims())
    const preview = state.planMutation(ports, mutation.windows)
    return { plan, mutation, preview, workspaces: plan.workspacesIn(preview.diff) }
  }
  let initial = planFromLiveState()
  if (initial.workspaces.some((ws) => state.transferLocks.isSaving(ws))) {
    await state.transferLocks.whenSaved(initial.workspaces)
    initial = planFromLiveState()
    const refusal = params.validateCommit?.(initial.mutation, initial.preview)
    if (refusal) {
      return { ok: false, code: refusal }
    }
  }
  const { plan: initialPlan, preview, workspaces: initialWorkspaces } = initial
  const primaryClaim = initialPlan.claims[0]
  if (!primaryClaim) {
    return { ok: false, code: 'item_not_found' }
  }
  if (initialWorkspaces.some((ws) => state.isTransferring(ws))) {
    return { ok: false, code: 'busy' }
  }
  const locked = new Set<WorkspaceIdentity>(initialWorkspaces)
  state.lockWorkspaces(locked)

  let createdWindow = false
  const destroyCreatedWindow = (): void => {
    if (createdWindow) {
      ports.persistence.clearWindowPayload(targetWindowKey)
      ports.windows.destroyWindow(targetWindowKey)
    }
  }
  try {
    // Step 1: ensure the target window exists and is ready (open layout subscription).
    if (isNewWindow) {
      const pendingPayload = encodeWindowOwnershipPayload({
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims: initialPlan.claims,
        view: initialViewForClaim(primaryClaim, preview.diff, targetWindowKey)
      })
      const kind = persistedKindForWindowClaims(initialPlan.claims)
      ports.persistence.setWindowPayload(targetWindowKey, pendingPayload, {
        parentWindowKey: initialPlan.parentWindowKey(state.currentWindowClaims(), preview.roots),
        ...(kind !== undefined ? { kind } : {})
      })
      const opened = await Promise.resolve(
        ports.windows.openWindow({
          kind: primaryClaim.kind,
          windowKey: targetWindowKey,
          primaryClaim,
          claims: initialPlan.claims,
          ...(opts.dropPoint ? { dropPoint: opts.dropPoint } : {}),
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
        destroyCreatedWindow()
        return { ok: false, code: 'target_failed' }
      }
    } else if (!ports.windows.isReady(targetWindowKey)) {
      const ready = await ports.windows.waitUntilReady(targetWindowKey, targetReadyTimeoutMs)
      if (!ready) {
        return { ok: false, code: 'target_failed' }
      }
    }

    // Recompute quiesce plan after awaiting target readiness in case rows/claims moved while booting.
    const livePlan = params.plan(targetWindowKey)
    const quiescePlan = state.planMutation(
      ports,
      livePlan.mutate(state.currentWindowClaims()).windows
    )
    for (const ws of livePlan.workspacesIn(quiescePlan.diff)) {
      if (!locked.has(ws)) {
        if (state.isTransferring(ws)) {
          destroyCreatedWindow()
          return { ok: false, code: 'busy' }
        }
        locked.add(ws)
        state.lockWorkspaces([ws])
      }
    }

    // Step 2 & 3: quiesce live source windows and commit atomically, re-quiescing newly-exposed sources (R4).
    const committed = await quiesceAndCommitLoop({
      state,
      ports,
      initialChanges: quiescePlan.diff.changes,
      locked,
      quiesceTimeoutMs,
      targetWindowKey,
      commit: ({ heldInputByPty, deliveredHeldPtys, quiescedWorkspacesBySource }) =>
        commitOwnershipTransferSync({
          state,
          ports,
          mutate: (current) => params.plan(targetWindowKey).mutate(current),
          validateCommit: params.validateCommit,
          heldInputByPty,
          deliveredHeldPtys,
          reason: 'claim',
          requiredLiveTargetWindowKey: targetWindowKey,
          resolveTargetView:
            isNewWindow || opts.select === true
              ? (diff) => ({
                  windowKey: targetWindowKey,
                  view: initialViewForClaim(
                    livePlan.claims[0] ?? primaryClaim,
                    diff,
                    targetWindowKey
                  )
                })
              : undefined,
          quiescedWorkspacesBySource
        })
    })

    if (!committed.ok) {
      destroyCreatedWindow()
      return committed
    }

    const selectedClaim = livePlan.claims[0] ?? primaryClaim
    if ((!isNewWindow || selectedClaim.kind === 'bot') && opts.select !== false) {
      const ref = workspaceRefForClaim(selectedClaim)
      if (ref) {
        ports.windows.selectWorkspace?.(
          targetWindowKey,
          ref,
          selectedClaim.kind === 'bot' ? { providesInitialSurface: true } : undefined
        )
      }
    }

    // Step 5: focus policy (§4.5); never steal focus if quit began mid-move.
    if (!state.frozenForQuit) {
      ports.windows.focusWindow(targetWindowKey, opts.cause === 'user' ? 'focus' : 'show-inactive')
    }
    return { ok: true, windowKey: targetWindowKey }
  } finally {
    state.unlockWorkspaces(locked)
  }
}
