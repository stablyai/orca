import {
  dropClaimsForItemGone,
  type ItemGoneEvent
} from '../../../shared/window-ownership/window-claim-mutations'
import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WorkspaceGoneToken } from './window-ownership-gone-tokens'
import type { WindowOwnershipState } from './window-ownership-state'
import { executeClaimMutationReconcile } from './window-ownership-transfer'

export function queueItemGone(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  quiesceTimeoutMs: number,
  item: ItemGoneEvent,
  enqueueMutation: (task: () => Promise<void>) => Promise<void>
): void {
  if (state.claimsByWindow.size === 0) {
    return
  }
  const workspaceIdentity =
    item.kind === 'workspace' ? workspaceIdentityOf(item.hostId, item.workspaceKey) : undefined
  const goneToken = workspaceIdentity ? state.goneTokens.begin(workspaceIdentity) : undefined
  void enqueueMutation(() =>
    runItemGoneMutation({
      state,
      ports,
      quiesceTimeoutMs,
      item,
      ...(goneToken !== undefined ? { goneToken } : {})
    })
  )
}

export async function runItemGoneMutation(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly item: ItemGoneEvent
  readonly goneToken?: WorkspaceGoneToken
  readonly quiesceTimeoutMs: number
}): Promise<void> {
  const { state, ports, item, goneToken, quiesceTimeoutMs } = params
  const workspaceIdentity =
    item.kind === 'workspace' ? workspaceIdentityOf(item.hostId, item.workspaceKey) : undefined
  try {
    const goneApplies =
      workspaceIdentity === undefined ||
      goneToken === undefined ||
      state.goneTokens.consume(workspaceIdentity, goneToken)
    if (!goneApplies || state.claimsByWindow.size === 0) {
      return
    }
    if (workspaceIdentity !== undefined) {
      state.confirmedGoneWorkspaces.add(workspaceIdentity)
    }
    await executeClaimMutationReconcile({
      state,
      ports,
      mutate: (current) =>
        workspaceIdentity !== undefined && goneToken?.cancelled
          ? { windows: current, windowsToClose: [], affectedWindowKeys: [] }
          : dropClaimsForItemGone(current, item),
      reason: 'item-gone',
      quiesceTimeoutMs
    })
  } finally {
    if (workspaceIdentity !== undefined && goneToken !== undefined) {
      state.goneTokens.finish(workspaceIdentity, goneToken)
    }
  }
}
