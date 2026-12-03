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
  ReopenLastClosedWindowResult,
  TransferReason
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  commitOwnershipTransferSync,
  quiesceAffectedSources,
  type CommitMutationFn
} from './window-ownership-commit'
import type { WindowOwnershipPorts } from './window-ownership-ports'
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
}): Promise<ClaimResult> {
  const { state, ports, item, target, opts, targetReadyTimeoutMs, quiesceTimeoutMs } = params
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
          ...(opts.bounds ? { bounds: opts.bounds } : {})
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

    // Step 2: quiesce live source windows.
    const transferId = randomUUID()
    const { heldInputByPty, quiescedSources } = await quiesceAffectedSources({
      state,
      ports,
      diff: quiescePlan.diff,
      transferId,
      quiesceTimeoutMs
    })

    // Step 3: synchronous atomic commit re-planned against live state (F1).
    const committed = commitOwnershipTransferSync({
      state,
      ports,
      mutate: (current) => assignWindowClaim(current, targetWindowKey, claim),
      heldInputByPty,
      reason: 'claim',
      requiredLiveTargetWindowKey: targetWindowKey,
      resolveTargetView:
        isNewWindow || opts.select === true
          ? (diff) => ({
              windowKey: targetWindowKey,
              view: initialViewForClaim(claim, diff, targetWindowKey)
            })
          : undefined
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
}): Promise<void> {
  const { state, ports, mutate, quiesceTimeoutMs } = params
  const previewMutation = mutate(state.currentWindowClaims())
  const previewPlan = state.planMutation(ports, previewMutation.windows)
  const locked = new Set<WorkspaceIdentity>(previewPlan.diff.changes.map((c) => c.workspace))
  state.lockWorkspaces(locked)
  try {
    const transferId = randomUUID()
    const { heldInputByPty, quiescedSources } = await quiesceAffectedSources({
      state,
      ports,
      diff: previewPlan.diff,
      transferId,
      quiesceTimeoutMs,
      skipWindows: params.skipQuiesceForWindows
    })
    const committed = commitOwnershipTransferSync({
      state,
      ports,
      mutate,
      heldInputByPty,
      reason: params.reason,
      skipCloseWindows: params.skipCloseWindows,
      closedItem: params.closedItem,
      closingFromWindowKey: params.closingFromWindowKey
    })
    if (!committed.ok) {
      for (const sourceKey of quiescedSources) {
        ports.windows.notifyReleaseAborted(sourceKey, transferId)
      }
    }
  } finally {
    state.unlockWorkspaces(locked)
  }
}

export async function executeReopenLastClosedWindow(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly targetReadyTimeoutMs: number
  readonly quiesceTimeoutMs: number
}): Promise<ReopenLastClosedWindowResult> {
  const { state, ports, targetReadyTimeoutMs, quiesceTimeoutMs } = params
  const record = state.lastClosedWindow
  state.lastClosedWindow = null
  const primary = record?.claims[0]
  if (!record || !primary) {
    return { ok: false, code: 'none' }
  }
  const result = await executeWindowClaim({
    state,
    ports,
    item: primary,
    target: 'new-window',
    opts: { cause: 'user', bounds: record.bounds },
    targetReadyTimeoutMs,
    quiesceTimeoutMs
  })
  if (!result.ok && result.code === 'busy' && !state.lastClosedWindow) {
    state.lastClosedWindow = record
  }
  return result
}
