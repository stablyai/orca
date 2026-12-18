// Tabs and groups joining a tab window (§6.3): whole groups move by claim, single tabs into its active group.

import {
  assignWindowClaim,
  type WindowClaimMutationResult
} from '../../../shared/window-ownership/window-claim-mutations'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import { ownerOfGroup } from '../../../shared/window-ownership/window-group-claims'
import {
  activeGroupOf,
  claimedGroupsOf,
  closeFoldedTabs,
  groupClaim,
  joinable,
  moveSteps,
  noClaimChange,
  runCommit,
  type Committed,
  type GroupTransferContext,
  type HeldInput
} from './window-group-commit'
import { groupOfTab, ownershipLevelsOf } from './window-group-ownership'
import { commitPanelTransfer, incomingPanelDuplicates } from './window-group-panel-tabs'

/**
 * §6.3: a whole group moves into a tab window as it is (a new split there, keeping its place and its
 * `returnTo`); single tabs join the window's active group.
 */
export async function moveIntoTabWindow(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  tabIds: readonly string[],
  windowKey: string,
  held: HeldInput
): Promise<Committed> {
  const { state, ports } = ctx
  const layout = ports.layout.readWorkspace?.(ws)
  const target = layout ? activeGroupOf(state, windowKey, layout) : undefined
  const claim = claimedGroupsOf(state, windowKey)[0]
  if (!layout || !target || !claim) {
    return { ok: false, code: 'commit_failed' }
  }
  const folds = incomingPanelDuplicates(ctx, ws, layout, tabIds, windowKey)
  const moving = tabIds.filter((id) => !folds.some((fold) => fold.tabId === id))
  const whole = layout.groups.flatMap((group) => {
    if (
      !group.tabOrder.every((id) => tabIds.includes(id)) ||
      ownerOfGroup(ownershipLevelsOf(state), ws, group.id) === windowKey
    ) {
      return []
    }
    const tabOrder = group.tabOrder.filter((id) => moving.includes(id))
    return tabOrder.length ? [{ id: group.id, tabOrder }] : []
  })
  const singles = moving.filter((id) => !whole.some((group) => group.tabOrder.includes(id)))
  const claims = whole.map((group) => {
    const holder = state.appliedGroups.get(ws)?.get(group.id)
    const held = holder
      ? claimedGroupsOf(state, holder).find((entry) => entry.groupId === group.id)
      : undefined
    return held ?? groupClaim(claim.hostId, claim.workspaceKey, group.id)
  })
  const assign: Parameters<typeof runCommit>[3] = (current) =>
    claims.reduce(
      (result, next) => mergeMutations(result, assignWindowClaim(result.windows, windowKey, next)),
      noClaimChange(current)
    )
  if (folds.length) {
    const moves = moveSteps(singles.filter((id) => groupOfTab(layout, id) !== target))
    return commitPanelTransfer(
      ctx,
      ws,
      claim.workspaceKey,
      windowKey,
      {
        folds,
        moves: [{ toGroupId: target, moves, foldEditors: true }]
      },
      whole,
      assign,
      held,
      'claim'
    )
  }
  if (whole.length > 0) {
    const moved = await runCommit(ctx, ws, null, assign, held, 'claim', { liveTarget: windowKey })
    if (!moved.ok) {
      return moved
    }
  }
  return singles.length === 0
    ? { ok: true }
    : joinGroup(ctx, ws, claim.workspaceKey, target, singles, held, windowKey)
}

function mergeMutations(
  a: WindowClaimMutationResult,
  b: WindowClaimMutationResult
): WindowClaimMutationResult {
  return {
    windows: b.windows,
    windowsToClose: [...new Set([...a.windowsToClose, ...b.windowsToClose])],
    affectedWindowKeys: [...new Set([...a.affectedWindowKeys, ...b.affectedWindowKeys])]
  }
}

/**
 * Tabs not yet in `groupId` move into it. S10: one showing a file the group already shows in the same
 * kind closes into that tab instead (a group shows a file once per kind; the file and its draft stay).
 */
export async function joinGroup(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  workspaceKey: string,
  groupId: string,
  tabIds: readonly string[],
  held: HeldInput,
  liveTarget: string
): Promise<Committed> {
  const layout = ctx.ports.layout.readWorkspace?.(ws)
  if (!layout) {
    return { ok: false, code: 'commit_failed' }
  }
  const outside = tabIds.filter((id) => groupOfTab(layout, id) !== groupId)
  const rest = joinable(layout, groupId, outside)
  const folds = outside.filter((id) => !rest.includes(id))
  if (rest.length > 0) {
    const moved = await runCommit(
      ctx,
      ws,
      { type: 'moveTabs', workspace: workspaceKey, toGroupId: groupId, moves: moveSteps(rest) },
      noClaimChange,
      held,
      'claim',
      { liveTarget }
    )
    if (!moved.ok) {
      return moved
    }
  }
  return closeFoldedTabs(ctx, ws, workspaceKey, folds, held, 'claim')
}
