import { randomUUID } from 'node:crypto'
import {
  assignWindowClaim,
  parentWindowKeyOfClaim
} from '../../../shared/window-ownership/window-claim-mutations'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  encodeWindowOwnershipPayload,
  type WindowClaim,
  type WindowClaims,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type {
  ProjectRootLookup,
  WorkspaceOwnerDiff
} from '../../../shared/window-ownership/window-owner-resolution'
import type {
  ClaimOptions,
  ClaimResult,
  ClaimTarget,
  TransferReason
} from '../../../shared/window-ownership/window-ownership-contracts'
import { commitOwnershipTransferSync, quiesceAffectedSources } from './window-ownership-commit'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import {
  initialViewForClaim,
  validateWindowClaimRequest,
  workspacesInDiff
} from './window-ownership-validation'

function lockWorkspaces(
  state: WindowOwnershipState,
  workspaces: Iterable<WorkspaceIdentity>
): void {
  for (const ws of workspaces) {
    state.transferringWorkspaces.add(ws)
  }
}

function unlockWorkspaces(
  state: WindowOwnershipState,
  workspaces: Iterable<WorkspaceIdentity>
): void {
  for (const ws of workspaces) {
    state.transferringWorkspaces.delete(ws)
  }
}

export async function executeWindowClaim(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly item: WindowClaim
  readonly target: ClaimTarget
  readonly opts: ClaimOptions
  readonly targetReadyTimeoutMs: number
  readonly quiesceTimeoutMs: number
}): Promise<ClaimResult> {
  const { state, ports, item, target, opts, targetReadyTimeoutMs, quiesceTimeoutMs } = params
  const validated = validateWindowClaimRequest(state.claimsByWindow, ports, item, target)
  if (!validated.ok) {
    return validated
  }
  const { claim } = validated

  const existingOwner = state.claimByItem.get(claimItemIdentity(claim))
  if (target !== 'new-window' && existingOwner === target.windowKey) {
    ports.windows.focusWindow(target.windowKey, opts.cause === 'user' ? 'focus' : 'show-inactive')
    return { ok: true, windowKey: target.windowKey }
  }

  const isNewWindow = target === 'new-window'
  const targetWindowKey = isNewWindow ? randomUUID() : target.windowKey
  const preview = state.planMutation(
    ports,
    assignWindowClaim(state.currentWindowClaims(), targetWindowKey, claim).windows
  )
  const initialWorkspaces = workspacesInDiff(preview.diff, claim)
  if (initialWorkspaces.some((ws) => state.transferringWorkspaces.has(ws))) {
    return { ok: false, code: 'busy' }
  }
  const locked = new Set<WorkspaceIdentity>(initialWorkspaces)
  lockWorkspaces(state, locked)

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
          primaryClaim: claim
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

    // Recompute plan after awaiting target readiness in case rows/claims moved while booting.
    const finalMutation = assignWindowClaim(state.currentWindowClaims(), targetWindowKey, claim)
    const finalPlan = state.planMutation(ports, finalMutation.windows)
    for (const ws of workspacesInDiff(finalPlan.diff, claim)) {
      if (!locked.has(ws)) {
        if (state.transferringWorkspaces.has(ws)) {
          if (createdWindow) {
            ports.persistence.clearWindowPayload(targetWindowKey)
            ports.windows.destroyWindow(targetWindowKey)
          }
          return { ok: false, code: 'busy' }
        }
        locked.add(ws)
        state.transferringWorkspaces.add(ws)
      }
    }

    // Step 2: quiesce live source windows.
    const transferId = randomUUID()
    const { heldInputByPty, quiescedSources } = await quiesceAffectedSources({
      state,
      ports,
      diff: finalPlan.diff,
      transferId,
      quiesceTimeoutMs
    })

    // Step 3: synchronous atomic commit.
    const targetView =
      isNewWindow || opts.select === true
        ? initialViewForClaim(claim, finalPlan.diff, targetWindowKey)
        : undefined
    const committed = commitOwnershipTransferSync({
      state,
      ports,
      nextWindows: finalMutation.windows,
      windowsToClose: finalMutation.windowsToClose,
      affectedWindowKeys: finalMutation.affectedWindowKeys,
      diff: finalPlan.diff,
      roots: finalPlan.roots,
      heldInputByPty,
      reason: 'claim',
      requiredLiveTargetWindowKey: targetWindowKey,
      targetViewUpdate: targetView ? { windowKey: targetWindowKey, view: targetView } : undefined
    })

    if (!committed.ok) {
      for (const sourceKey of quiescedSources) {
        ports.windows.notifyReleaseAborted(sourceKey, transferId)
      }
      if (createdWindow) {
        ports.persistence.clearWindowPayload(targetWindowKey)
        ports.windows.destroyWindow(targetWindowKey)
      }
      return committed
    }

    // Step 5: focus policy (§4.5).
    ports.windows.focusWindow(targetWindowKey, opts.cause === 'user' ? 'focus' : 'show-inactive')
    return { ok: true, windowKey: targetWindowKey }
  } finally {
    unlockWorkspaces(state, locked)
  }
}

export async function executeClaimMutationReconcile(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly nextWindows: readonly WindowClaims[]
  readonly windowsToClose: readonly string[]
  readonly affectedWindowKeys: readonly string[]
  readonly reason: TransferReason
  readonly quiesceTimeoutMs: number
  readonly skipQuiesceForWindows?: ReadonlySet<string>
  readonly precomputed?: { readonly roots: ProjectRootLookup; readonly diff: WorkspaceOwnerDiff }
}): Promise<void> {
  const { state, ports, quiesceTimeoutMs } = params
  const plan = params.precomputed ?? state.planMutation(ports, params.nextWindows)
  const locked = new Set<WorkspaceIdentity>(plan.diff.changes.map((c) => c.workspace))
  lockWorkspaces(state, locked)
  try {
    const transferId = randomUUID()
    const { heldInputByPty, quiescedSources } = await quiesceAffectedSources({
      state,
      ports,
      diff: plan.diff,
      transferId,
      quiesceTimeoutMs,
      skipWindows: params.skipQuiesceForWindows
    })
    const committed = commitOwnershipTransferSync({
      state,
      ports,
      nextWindows: params.nextWindows,
      windowsToClose: params.windowsToClose,
      affectedWindowKeys: params.affectedWindowKeys,
      diff: plan.diff,
      roots: plan.roots,
      heldInputByPty,
      reason: params.reason
    })
    if (!committed.ok) {
      for (const sourceKey of quiescedSources) {
        ports.windows.notifyReleaseAborted(sourceKey, transferId)
      }
    }
  } finally {
    unlockWorkspaces(state, locked)
  }
}
