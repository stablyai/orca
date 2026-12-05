import { randomUUID } from 'node:crypto'
import { assignWindowClaim } from '../../../shared/window-ownership/window-claim-mutations'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  encodeWindowOwnershipPayload,
  type WindowClaim,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { parentWindowKeyOfClaim } from '../../../shared/window-ownership/window-owner-resolution'
import type {
  ClaimOptions,
  ClaimResult,
  ClaimTarget,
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
    (item.kind === 'project' || item.kind === 'bot') &&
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

  const isNewWindow = target === 'new-window'
  const targetWindowKey = isNewWindow ? randomUUID() : target.windowKey
  const preview = state.planMutation(
    ports,
    assignWindowClaim(state.currentWindowClaims(), targetWindowKey, claim).windows
  )
  const initialWorkspaces = workspacesInDiff(preview.diff, claim)
  if (initialWorkspaces.some((ws) => state.isTransferring(ws))) {
    return { ok: false, code: 'busy' }
  }
  const locked = new Set<WorkspaceIdentity>(initialWorkspaces)
  state.lockWorkspaces(locked)

  let createdWindow = false
  try {
    // Step 1: ensure the target window exists and is ready (open layout subscription).
    if (isNewWindow) {
      const initialView = initialViewForClaim(claim, preview.diff, targetWindowKey)
      const parentWindowKey = parentWindowKeyOfClaim(
        claim,
        state.currentWindowClaims(),
        preview.roots,
        targetWindowKey
      )
      const pendingPayload = encodeWindowOwnershipPayload({
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims: [claim],
        view: initialView
      })
      ports.persistence.setWindowPayload(targetWindowKey, pendingPayload, { parentWindowKey })
      const opened = await Promise.resolve(
        ports.windows.openWindow({
          kind: claim.kind,
          windowKey: targetWindowKey,
          primaryClaim: claim,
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

    // Recompute quiesce plan after awaiting target readiness in case rows/claims moved while booting.
    const quiesceMutation = assignWindowClaim(state.currentWindowClaims(), targetWindowKey, claim)
    const quiescePlan = state.planMutation(ports, quiesceMutation.windows)
    for (const ws of workspacesInDiff(quiescePlan.diff, claim)) {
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

    // Step 2 & 3: quiesce live source windows and commit atomically, re-quiescing newly-exposed sources (R4).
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
          mutate: (current) => assignWindowClaim(current, targetWindowKey, claim),
          heldInputByPty,
          deliveredHeldPtys,
          reason: 'claim',
          requiredLiveTargetWindowKey: targetWindowKey,
          resolveTargetView:
            isNewWindow || opts.select === true
              ? (diff) => ({
                  windowKey: targetWindowKey,
                  view: initialViewForClaim(claim, diff, targetWindowKey)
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
  readonly skipQuiesceForWindows?: ReadonlySet<string>
  readonly skipCloseWindows?: boolean
  readonly closedItem?: WindowClaim
  readonly closingFromWindowKey?: string
}): Promise<boolean> {
  const { state, ports, mutate, quiesceTimeoutMs } = params
  const previewMutation = mutate(state.currentWindowClaims())
  const previewPlan = state.planMutation(ports, previewMutation.windows)
  const locked = new Set<WorkspaceIdentity>(previewPlan.diff.changes.map((c) => c.workspace))
  state.lockWorkspaces(locked)
  try {
    const result = await quiesceAndCommitLoop({
      state,
      ports,
      initialChanges: previewPlan.diff.changes,
      locked,
      quiesceTimeoutMs,
      skipQuiesceForWindows: params.skipQuiesceForWindows,
      commit: ({ heldInputByPty, deliveredHeldPtys, quiescedWorkspacesBySource, allowReQuiesce }) =>
        commitOwnershipTransferSync({
          state,
          ports,
          mutate,
          heldInputByPty,
          deliveredHeldPtys,
          reason: params.reason,
          skipCloseWindows: params.skipCloseWindows,
          closedItem: params.closedItem,
          closingFromWindowKey: params.closingFromWindowKey,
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
