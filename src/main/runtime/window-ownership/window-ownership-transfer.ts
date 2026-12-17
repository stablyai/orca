import { randomUUID } from 'node:crypto'
import { assignWindowClaim } from '../../../shared/window-ownership/window-claim-mutations'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  encodeWindowOwnershipPayload,
  isFloatingTerminalWindowClaim,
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
  ClaimResult,
  ClaimTarget,
  OwnershipMoveFailedRetry,
  TransferReason
} from '../../../shared/window-ownership/window-ownership-contracts'
import { commitOwnershipTransferSync, type CommitMutationFn } from './window-ownership-commit'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { quiesceAndCommitLoop } from './window-ownership-quiesce-loop'
import type { WindowGroupOwnership } from './window-group-service'
import { waitForInitialRowsBounded } from './window-ownership-initial-rows'
import type { WindowOwnershipState } from './window-ownership-state'
import {
  initialViewForClaim,
  type ClaimableWindowClaim,
  validateWindowClaimRequest,
  workspacesInDiff
} from './window-ownership-validation'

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
  const validated = validateWindowClaimRequest(state.claimsByWindow, ports, item, target)
  if (!validated.ok) {
    return validated
  }
  const { claim } = validated

  const existingOwner = state.claimByItem.get(claimItemIdentity(claim))
  if (target !== 'new-window' && existingOwner === target.windowKey) {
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
  /** Un-deduplicated claims for Move anyway retry so evicted children stay in the batch. */
  readonly retryItems?: readonly WindowClaim[]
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
  readonly plan: (targetWindowKey: string) => ClaimTransferPlan
}): Promise<ClaimResult> {
  const { state, ports, target, opts, targetReadyTimeoutMs, quiesceTimeoutMs } = params
  const isNewWindow = target === 'new-window'
  const targetWindowKey = isNewWindow ? randomUUID() : target.windowKey
  const initialPlan = params.plan(targetWindowKey)
  const primaryClaim = initialPlan.claims[0]
  if (!primaryClaim) {
    return { ok: false, code: 'item_not_found' }
  }
  const preview = state.planMutation(ports, initialPlan.mutate(state.currentWindowClaims()).windows)
  const initialWorkspaces = initialPlan.workspacesIn(preview.diff)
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
      ports.persistence.setWindowPayload(targetWindowKey, pendingPayload, {
        parentWindowKey: initialPlan.parentWindowKey(state.currentWindowClaims(), preview.roots)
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
      getClosingWindows: () =>
        new Set(params.plan(targetWindowKey).mutate(state.currentWindowClaims()).windowsToClose),
      discardUnsavedBrowserPages: opts.discardUnsavedBrowserPages,
      retry: {
        kind: 'claim',
        items: livePlan.retryItems ?? livePlan.claims,
        target,
        ...(opts.dropPoint ? { dropPoint: opts.dropPoint } : {})
      },
      commit: ({ heldInputByPty, deliveredHeldPtys, quiescedWorkspacesBySource, allowReQuiesce }) =>
        commitOwnershipTransferSync({
          state,
          ports,
          mutate: (current) => params.plan(targetWindowKey).mutate(current),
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
          quiescedWorkspacesBySource,
          allowReQuiesce
        })
    })

    if (!committed.ok) {
      destroyCreatedWindow()
      return committed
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

export async function executeClaimMutationReconcile(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly mutate: CommitMutationFn
  readonly reason: TransferReason
  readonly quiesceTimeoutMs: number
  readonly beforeCommit?: () => boolean
  readonly skipQuiesceForWindows?: ReadonlySet<string>
  readonly skipCloseWindows?: boolean
  readonly discardUnsavedBrowserPages?: boolean
  readonly retry?: OwnershipMoveFailedRetry
}): Promise<boolean> {
  const { state, ports, mutate, quiesceTimeoutMs } = params
  const previewMutation = mutate(state.currentWindowClaims())
  const previewPlan = state.planMutation(ports, previewMutation.windows)
  const locked = new Set<WorkspaceIdentity>(previewPlan.diff.changes.map((c) => c.workspace))
  const protectClosing = params.reason === 'release' || params.reason === 'window-closed'
  state.lockWorkspaces(locked)
  try {
    const result = await quiesceAndCommitLoop({
      state,
      ports,
      initialChanges: previewPlan.diff.changes,
      locked,
      quiesceTimeoutMs,
      beforeCommit: params.beforeCommit,
      skipQuiesceForWindows: params.skipQuiesceForWindows,
      ...(protectClosing
        ? {
            getClosingWindows: () => new Set(mutate(state.currentWindowClaims()).windowsToClose),
            discardUnsavedBrowserPages: params.discardUnsavedBrowserPages,
            retry: params.retry
          }
        : {}),
      commit: ({ heldInputByPty, deliveredHeldPtys, quiescedWorkspacesBySource, allowReQuiesce }) =>
        commitOwnershipTransferSync({
          state,
          ports,
          mutate,
          heldInputByPty,
          deliveredHeldPtys,
          reason: params.reason,
          skipCloseWindows: params.skipCloseWindows,
          quiescedWorkspacesBySource,
          skipQuiesceForWindows: params.skipQuiesceForWindows,
          allowReQuiesce
        })
    })
    return result.ok
  } finally {
    state.unlockWorkspaces(locked)
  }
}
