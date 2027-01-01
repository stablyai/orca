import type { WindowClaimMutationResult } from '#shared/window-ownership/window-claim-mutations'
import type { WindowOwnershipView, WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { WorkspaceOwnerDiff } from '#shared/window-ownership/window-owner-resolution'
import type {
  ClaimRefusalCode,
  TransferReason
} from '#shared/window-ownership/window-ownership-contracts'
import { commitOwnershipTransferSync, type CommitMutationFn } from './window-ownership-commit'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { quiesceAndCommitLoop } from './window-ownership-quiesce-loop'
import type { WindowOwnershipState } from './window-ownership-state'
import { handOverTextsOfClosingWindows } from './window-removed-text-handover'

export async function executeClaimMutationReconcile(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly mutate: CommitMutationFn
  readonly validateCommit?: (
    mutation: WindowClaimMutationResult,
    plan: ReturnType<WindowOwnershipState['planMutation']>
  ) => ClaimRefusalCode | null
  readonly requiredLiveTargetWindowKey?: string
  readonly resolveTargetView?: (
    diff: WorkspaceOwnerDiff
  ) => { readonly windowKey: string; readonly view: WindowOwnershipView } | undefined
  readonly reason: TransferReason
  readonly quiesceTimeoutMs: number
  readonly beforeCommit?: () => boolean
  readonly skipQuiesceForWindows?: ReadonlySet<string>
  readonly skipCloseWindows?: boolean
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: ClaimRefusalCode }> {
  const { state, ports, mutate, quiesceTimeoutMs } = params
  const previewMutation = mutate(state.currentWindowClaims())
  const previewPlan = state.planMutation(ports, previewMutation.windows)
  const locked = new Set<WorkspaceIdentity>(previewPlan.diff.changes.map((c) => c.workspace))
  state.lockWorkspaces(locked)
  try {
    if (params.reason === 'item-gone') {
      await handOverTextsOfClosingWindows(
        state,
        ports,
        previewMutation.windowsToClose,
        quiesceTimeoutMs
      )
    }
    return await quiesceAndCommitLoop({
      state,
      ports,
      initialChanges: previewPlan.diff.changes,
      locked,
      quiesceTimeoutMs,
      targetWindowKey: params.requiredLiveTargetWindowKey,
      beforeCommit: params.beforeCommit,
      skipQuiesceForWindows: params.skipQuiesceForWindows,
      commit: ({ heldInputByPty, deliveredHeldPtys, quiescedWorkspacesBySource }) =>
        commitOwnershipTransferSync({
          state,
          ports,
          mutate,
          validateCommit: params.validateCommit,
          requiredLiveTargetWindowKey: params.requiredLiveTargetWindowKey,
          resolveTargetView: params.resolveTargetView,
          heldInputByPty,
          deliveredHeldPtys,
          reason: params.reason,
          skipCloseWindows: params.skipCloseWindows,
          quiescedWorkspacesBySource,
          skipQuiesceForWindows: params.skipQuiesceForWindows
        })
    })
  } finally {
    state.unlockWorkspaces(locked)
  }
}
