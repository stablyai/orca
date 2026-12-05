// Tab and group moves between the windows of one workspace (§6.1, §6.3): a new tab window, an existing one, or back.

import { randomUUID } from 'node:crypto'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { assignWindowClaim } from '../../../shared/window-ownership/window-claim-mutations'
import {
  isTabWindowClaims,
  workspaceIdentityOf,
  type GroupWindowClaim,
  type WindowClaims,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { tabsPoppedOutWith } from '../../../shared/window-ownership/window-group-layout-moves'
import type {
  ClaimOptions,
  ClaimResult,
  ClaimTarget
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  activeGroupOf,
  claimedGroupsOf,
  finishHeld,
  groupClaim,
  joinable,
  moveSteps,
  noClaimChange,
  ownerOfWorkspace,
  quiesceTabs,
  runCommit,
  type Committed,
  type GroupTransferContext,
  type HeldInput
} from './window-group-commit'
import { groupOfTab, ownerOfTab } from './window-group-ownership'
import { moveBack } from './window-group-release'
import { layoutReaderOf } from './window-ownership-commit'

export type TabsMoveParams = {
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly tabIds: readonly string[]
  readonly target: ClaimTarget
  readonly opts: ClaimOptions
}

/** Move tabs of one workspace to a new tab window, an existing tab window of it, or back to its owner (§6.1–6.3). */
export async function executeTabsMove(
  ctx: GroupTransferContext,
  params: TabsMoveParams
): Promise<ClaimResult> {
  const { state, ports } = ctx
  const { hostId, workspaceKey, opts } = params
  const ws = workspaceIdentityOf(hostId, workspaceKey)
  const layout = ports.layout.readWorkspace?.(ws)
  if (!layout || params.tabIds.length === 0) {
    return { ok: false, code: 'item_not_found' }
  }
  if (params.tabIds.some((tabId) => groupOfTab(layout, tabId) === undefined)) {
    return { ok: false, code: 'item_not_found' }
  }
  const owner = ownerOfWorkspace(state, ws)
  const targetKey = params.target === 'new-window' ? null : params.target.windowKey
  const targetClaims = targetKey ? state.claimsByWindow.get(targetKey) : undefined
  const intoTabWindow =
    targetKey !== null &&
    targetKey !== owner &&
    targetClaims !== undefined &&
    isTabWindowClaims(targetClaims) &&
    targetClaims[0]?.kind === 'group' &&
    workspaceIdentityOf(targetClaims[0].hostId, targetClaims[0].workspaceKey) === ws
  // S9: a tab moves only between the windows of its workspace.
  if (targetKey !== null && targetKey !== owner && !intoTabWindow) {
    return { ok: false, code: 'invalid_target' }
  }
  if (state.isTransferring(ws)) {
    return { ok: false, code: 'busy' }
  }
  const tabIds = [...new Set(params.tabIds.flatMap((tabId) => tabsPoppedOutWith(layout, tabId)))]
  state.lockWorkspaces([ws])
  const windowKey = targetKey ?? randomUUID()
  let createdWindow = false
  try {
    if (targetKey === null) {
      const anchor = groupOfTab(layout, tabIds[0]!)!
      const opened = await Promise.resolve(
        ports.windows.openWindow({
          kind: 'tab',
          windowKey,
          primaryClaim: groupClaim(hostId, workspaceKey, anchor),
          ...(opts.bounds !== undefined ? { bounds: opts.bounds } : {})
        })
      )
      if (!opened) {
        return { ok: false, code: 'target_failed' }
      }
      createdWindow = true
    }
    if (!ports.windows.isReady(windowKey)) {
      const ready = await ports.windows.waitUntilReady(windowKey, ctx.targetReadyTimeoutMs)
      if (!ready) {
        if (createdWindow) {
          ports.windows.destroyWindow(windowKey)
        }
        return { ok: false, code: 'target_failed' }
      }
    }
    const read = layoutReaderOf(ports)
    const moving = tabIds.filter((tabId) => ownerOfTab(state, read, ws, tabId) !== windowKey)
    if (moving.length === 0) {
      return { ok: true, windowKey }
    }
    const held = await quiesceTabs(ctx, ws, moving, new Set([windowKey]))
    const committed =
      targetKey === null
        ? await popOut(ctx, ws, hostId, workspaceKey, moving, windowKey, held)
        : intoTabWindow
          ? await moveIntoTabWindow(ctx, ws, moving, windowKey, held)
          : await moveBack(ctx, ws, moving, held, 'release')
    finishHeld(ctx, held, held.transfers, committed.ok)
    if (!committed.ok) {
      if (createdWindow && !state.claimsByWindow.has(windowKey)) {
        ports.windows.destroyWindow(windowKey)
      }
      return { ok: false, code: committed.code }
    }
    if (!state.frozenForQuit && state.claimsByWindow.has(windowKey)) {
      ports.windows.focusWindow(windowKey, opts.cause === 'user' ? 'focus' : 'show-inactive')
    }
    return { ok: true, windowKey }
  } finally {
    state.unlockWorkspaces([ws])
  }
}

/** §6.1: a whole group is claimed as it is; a tab sharing its strip is split off beside it first. */
async function popOut(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  hostId: ExecutionHostId,
  workspaceKey: string,
  tabIds: readonly string[],
  windowKey: string,
  held: HeldInput
): Promise<Committed> {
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
      targetView: () => targetView(source.id)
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
      { targetView: () => (groupId ? targetView(groupId) : undefined) }
    )
    if (!split.ok || !groupId) {
      return split.ok ? { ok: false, code: 'commit_failed' } : split
    }
  }
  return joinGroup(ctx, ws, workspaceKey, groupId, tabIds, held)
}

/** §6.3: tabs join the target tab window's active group. */
async function moveIntoTabWindow(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  tabIds: readonly string[],
  windowKey: string,
  held: HeldInput
): Promise<Committed> {
  const layout = ctx.ports.layout.readWorkspace?.(ws)
  const target = layout ? activeGroupOf(ctx.state, windowKey, layout) : undefined
  const claim = claimedGroupsOf(ctx.state, windowKey)[0]
  if (!target || !claim) {
    return { ok: false, code: 'commit_failed' }
  }
  return joinGroup(ctx, ws, claim.workspaceKey, target, tabIds, held)
}

/**
 * Tabs not yet in `groupId` move into it. S10: one showing a file the group already shows in the same
 * kind closes into that tab instead (a group shows a file once per kind; the file and its draft stay).
 */
async function joinGroup(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  workspaceKey: string,
  groupId: string,
  tabIds: readonly string[],
  held: HeldInput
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
      'claim'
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
      'claim'
    )
    if (!closed.ok) {
      return closed
    }
  }
  return { ok: true }
}

/**
 * §6.2/S8: claimed tabs go back to the workspace's owner. A window's lone popped-out group returns into
 * its origin strip; any other group stays where it is in the tree and only its claim drops.
 */
