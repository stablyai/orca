// Tabs and groups joining a tab window (§6.3): whole groups move by claim, single tabs into its active group.

import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  assignWindowClaim,
  type WindowClaimMutationResult
} from '../../../shared/window-ownership/window-claim-mutations'
import type {
  GroupWindowClaim,
  WindowClaims,
  WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { ownerOfGroup } from '../../../shared/window-ownership/window-group-claims'
import {
  activeGroupOf,
  claimedGroupsOf,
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

/**
 * §6.3: a whole group moves into a tab window as it is (a new split there, keeping its place and its
 * `returnTo`); single tabs join the window's active group.
 */
export async function moveIntoTabWindow(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  tabIds: readonly string[],
  windowKey: string,
  held: HeldInput,
  canCloseWindows?: (windowsToClose: readonly string[]) => boolean
): Promise<Committed> {
  const { state, ports } = ctx
  const layout = ports.layout.readWorkspace?.(ws)
  const target = layout ? activeGroupOf(state, windowKey, layout) : undefined
  const claim = claimedGroupsOf(state, windowKey)[0]
  if (!layout || !target || !claim) {
    return { ok: false, code: 'commit_failed' }
  }
  const whole = layout.groups.filter(
    (group) =>
      group.tabOrder.length > 0 &&
      group.tabOrder.every((id) => tabIds.includes(id)) &&
      ownerOfGroup(ownershipLevelsOf(state), ws, group.id) !== windowKey
  )
  if (whole.length > 0) {
    const claims = whole.map((group) => {
      const holder = state.appliedGroups.get(ws)?.get(group.id)
      const held = holder
        ? claimedGroupsOf(state, holder).find((entry) => entry.groupId === group.id)
        : undefined
      return held ?? groupClaim(claim.hostId, claim.workspaceKey, group.id)
    })
    const moved = await runCommit(
      ctx,
      ws,
      null,
      (current) =>
        claims.reduce(
          (result, next) =>
            mergeMutations(result, assignWindowClaim(result.windows, windowKey, next)),
          noClaimChange(current)
        ),
      held,
      'claim',
      { liveTarget: windowKey, ...(canCloseWindows ? { canCloseWindows } : {}) }
    )
    if (!moved.ok) {
      return moved
    }
  }
  const singles = tabIds.filter((id) => !whole.some((group) => group.tabOrder.includes(id)))
  return singles.length === 0
    ? { ok: true }
    : joinGroup(ctx, ws, claim.workspaceKey, target, singles, held, windowKey, canCloseWindows)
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
  liveTarget: string,
  canCloseWindows?: (windowsToClose: readonly string[]) => boolean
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
      { liveTarget, ...(canCloseWindows ? { canCloseWindows } : {}) }
    )
    if (!moved.ok) {
      return moved
    }
  }
  for (const tabId of folds) {
    const closed = await runCommit(
      ctx,
      ws,
      { type: 'closeTabs', workspace: workspaceKey, tabIds: [tabId] },
      noClaimChange,
      held,
      'claim',
      canCloseWindows ? { canCloseWindows } : {}
    )
    if (!closed.ok) {
      return closed
    }
  }
  return { ok: true }
}

/** §6.1: a whole group is claimed as it is; a tab sharing its strip is split off beside it first. */
export async function popOut(
  ctx: GroupTransferContext,
  args: {
    ws: WorkspaceIdentity
    hostId: ExecutionHostId
    workspaceKey: string
    tabIds: readonly string[]
    windowKey: string
    held: HeldInput
    canCloseWindows?: (windowsToClose: readonly string[]) => boolean
  }
): Promise<Committed> {
  const { ws, hostId, workspaceKey, tabIds, windowKey, held, canCloseWindows } = args
  const layout = ctx.ports.layout.readWorkspace?.(ws)
  const first = tabIds[0]!
  const sourceId = layout ? groupOfTab(layout, first) : undefined
  const source = layout?.groups.find((group) => group.id === sourceId)
  if (!layout || !source) {
    return { ok: false, code: 'commit_failed' }
  }
  const targetView = (groupId: string) => ({
    windowKey,
    view: {
      activeWorkspace: { hostId, workspaceKey },
      activeRepoId: null,
      split: {
        activeGroupId: groupId,
        activeTabId: first,
        activeTabType: null,
        activeFileId: null,
        activeBrowserTabId: null
      }
    }
  })
  const assign =
    (groupId: string, returnTo?: GroupWindowClaim['returnTo']) =>
    (current: readonly WindowClaims[]) =>
      assignWindowClaim(current, windowKey, groupClaim(hostId, workspaceKey, groupId, returnTo))
  let groupId: string | undefined
  if (source.tabOrder.every((id) => tabIds.includes(id))) {
    groupId = source.id
    const claimed = await runCommit(ctx, ws, null, assign(source.id), held, 'claim', {
      targetView: () => targetView(source.id),
      liveTarget: windowKey,
      ...(canCloseWindows ? { canCloseWindows } : {})
    })
    if (!claimed.ok) {
      return claimed
    }
  } else {
    const remaining = source.tabOrder.filter((id) => !tabIds.includes(id))
    const after = source.tabOrder.slice(source.tabOrder.indexOf(first) + 1)
    const returnTo = {
      groupId: source.id,
      beforeTabId: after.find((id) => remaining.includes(id)) ?? null
    }
    const split = await runCommit(
      ctx,
      ws,
      {
        type: 'splitGroup',
        workspace: workspaceKey,
        tabId: first,
        besideGroupId: source.id,
        direction: 'right'
      },
      (current, result) => {
        groupId = result?.groupId
        return groupId ? assign(groupId, returnTo)(current) : noClaimChange(current)
      },
      held,
      'claim',
      {
        targetView: () => (groupId ? targetView(groupId) : undefined),
        liveTarget: windowKey,
        ...(canCloseWindows ? { canCloseWindows } : {})
      }
    )
    if (!split.ok || !groupId) {
      return split.ok ? { ok: false, code: 'commit_failed' } : split
    }
  }
  return joinGroup(ctx, ws, workspaceKey, groupId, tabIds, held, windowKey, canCloseWindows)
}
