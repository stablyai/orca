import { randomUUID } from 'node:crypto'
import { assignWindowClaim } from '../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  encodeWindowOwnershipPayload,
  type WindowClaim,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  parentWindowKeyOfClaim,
  type WorkspaceOwnerChange
} from '../../../shared/window-ownership/window-owner-resolution'
import type {
  ClaimOptions,
  ClaimResult,
  ClaimTarget,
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

const MAX_REQUIESCE_ROUNDS = 2

function recordQuiescedChanges(
  quiescedBySource: Map<string, Set<WorkspaceIdentity>>,
  changes: readonly WorkspaceOwnerChange[],
  ports: WindowOwnershipPorts,
  skipWindows?: ReadonlySet<string>
): void {
  for (const change of changes) {
    if (change.toWindowKey !== MAIN_WINDOW_KEY && !ports.windows.isLive(change.toWindowKey)) {
      continue
    }
    if (skipWindows?.has(change.fromWindowKey) || !ports.windows.isLive(change.fromWindowKey)) {
      continue
    }
    let set = quiescedBySource.get(change.fromWindowKey)
    if (!set) {
      set = new Set()
      quiescedBySource.set(change.fromWindowKey, set)
    }
    set.add(change.workspace)
  }
}

function mergeHeldInputMaps(
  target: Map<string, string>,
  incoming: ReadonlyMap<string, string>
): void {
  for (const [ptyId, text] of incoming) {
    if (text.length > 0) {
      target.set(ptyId, (target.get(ptyId) ?? '') + text)
    }
  }
}

async function quiesceAndCommitLoop(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly initialChanges: readonly WorkspaceOwnerChange[]
  readonly locked: Set<WorkspaceIdentity>
  readonly quiesceTimeoutMs: number
  readonly skipQuiesceForWindows?: ReadonlySet<string>
  readonly commit: (args: {
    readonly heldInputByPty: ReadonlyMap<string, string>
    readonly quiescedWorkspacesBySource: ReadonlyMap<string, ReadonlySet<WorkspaceIdentity>>
    readonly allowReQuiesce: boolean
  }) => ReturnType<typeof commitOwnershipTransferSync>
}): Promise<
  { readonly ok: true } | { readonly ok: false; readonly code: 'target_failed' | 'commit_failed' }
> {
  const { state, ports, locked, quiesceTimeoutMs, skipQuiesceForWindows, commit } = params
  const heldInputByPty = new Map<string, string>()
  const quiescedWorkspacesBySource = new Map<string, Set<WorkspaceIdentity>>()
  const quiescedTransfers: { sourceKey: string; transferId: string }[] = []
  let changesToQuiesce = params.initialChanges

  for (let round = 0; round <= MAX_REQUIESCE_ROUNDS; round += 1) {
    if (changesToQuiesce.length > 0) {
      const transferId = randomUUID()
      const roundResult = await quiesceAffectedSources({
        state,
        ports,
        diff: { changes: changesToQuiesce, batches: [] },
        transferId,
        quiesceTimeoutMs,
        skipWindows: skipQuiesceForWindows
      })
      mergeHeldInputMaps(heldInputByPty, roundResult.heldInputByPty)
      recordQuiescedChanges(
        quiescedWorkspacesBySource,
        changesToQuiesce,
        ports,
        skipQuiesceForWindows
      )
      for (const sourceKey of roundResult.quiescedSources) {
        quiescedTransfers.push({ sourceKey, transferId })
      }
    }
    const attempt = commit({
      heldInputByPty,
      quiescedWorkspacesBySource,
      allowReQuiesce: round < MAX_REQUIESCE_ROUNDS
    })
    if (!attempt.ok && attempt.code === 'needs_quiesce') {
      for (const change of attempt.unquiescedChanges) {
        if (!locked.has(change.workspace)) {
          locked.add(change.workspace)
          state.lockWorkspaces([change.workspace])
        }
      }
      changesToQuiesce = attempt.unquiescedChanges
      continue
    }
    if (!attempt.ok) {
      for (const { sourceKey, transferId } of quiescedTransfers) {
        ports.windows.notifyReleaseAborted(sourceKey, transferId)
      }
    }
    return attempt
  }
  return { ok: false, code: 'commit_failed' }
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
      commit: ({ heldInputByPty, quiescedWorkspacesBySource, allowReQuiesce }) =>
        commitOwnershipTransferSync({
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
}): Promise<void> {
  const { state, ports, mutate, quiesceTimeoutMs } = params
  const previewMutation = mutate(state.currentWindowClaims())
  const previewPlan = state.planMutation(ports, previewMutation.windows)
  const locked = new Set<WorkspaceIdentity>(previewPlan.diff.changes.map((c) => c.workspace))
  state.lockWorkspaces(locked)
  try {
    await quiesceAndCommitLoop({
      state,
      ports,
      initialChanges: previewPlan.diff.changes,
      locked,
      quiesceTimeoutMs,
      skipQuiesceForWindows: params.skipQuiesceForWindows,
      commit: ({ heldInputByPty, quiescedWorkspacesBySource, allowReQuiesce }) =>
        commitOwnershipTransferSync({
          state,
          ports,
          mutate,
          heldInputByPty,
          reason: params.reason,
          skipCloseWindows: params.skipCloseWindows,
          quiescedWorkspacesBySource,
          skipQuiesceForWindows: params.skipQuiesceForWindows,
          allowReQuiesce
        })
    })
  } finally {
    state.unlockWorkspaces(locked)
  }
}
