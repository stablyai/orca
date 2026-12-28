// Tab and group moves between the windows of one workspace: a new tab window, an existing one, or back.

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
import { resolveSessionTabRow } from '#shared/workspace-layout/old-client/old-client-session-tab-rows'
import { splitSelectionOf } from '../../../shared/window-ownership/window-split-selection'
import { tabsPoppedOutWith } from '../../../shared/window-ownership/window-group-layout-moves'
import type {
  ClaimOptions,
  ClaimResult,
  ClaimTarget
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  finishHeld,
  groupClaim,
  noClaimChange,
  ownerOfWorkspace,
  quiesceTabs,
  reportQuiesceTabsFailure,
  reportTabsMoveFailure,
  returnToOf,
  runCommit,
  showInFront,
  type Committed,
  type GroupTransferContext,
  type HeldInput
} from './window-group-commit'
import { presentArrival, showsArrival } from './window-arrival-front'
import { groupOfTab, ownerOfTab } from './window-group-ownership'
import { joinGroup, moveIntoTabWindow } from './window-group-join'
import { moveBack } from './window-group-release'

export type TabsMoveParams = {
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly tabIds: readonly string[]
  readonly target: ClaimTarget
  readonly opts: ClaimOptions
  /** The user moved a strip, not its tabs, so it stays a strip of its own where it can. */
  readonly asGroup?: boolean
}

/** Move tabs of one workspace to a new tab window, an existing tab window of it, or back to its owner. */
export async function executeTabsMove(
  ctx: GroupTransferContext,
  params: TabsMoveParams
): Promise<ClaimResult> {
  const { state, ports } = ctx
  const { hostId, workspaceKey, opts } = params
  const ws = workspaceIdentityOf(hostId, workspaceKey)
  const layout = ports.layout.readWorkspace?.(ws)
  // The CLI sends published row ids, which need not be layout ids.
  const requested = params.tabIds.map(
    (tabId) => (layout && resolveSessionTabRow(layout, tabId)?.tab.id) ?? tabId
  )
  if (
    !layout ||
    requested.length === 0 ||
    requested.some((tabId) => groupOfTab(layout, tabId) === undefined)
  ) {
    // Main's copy of an outdated server's layout is at best a mirror, so a miss there is not proof of removal.
    return {
      ok: false,
      code: ports.layout.isOutdatedHost?.(hostId) ? 'host_outdated' : 'item_not_found'
    }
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
  // A tab moves only between the windows of its workspace.
  if (targetKey !== null && targetKey !== owner && !intoTabWindow) {
    return { ok: false, code: 'invalid_target' }
  }
  if (state.isTransferring(ws)) {
    return { ok: false, code: 'busy' }
  }
  // Archived workspaces are not claim targets; moving tabs back to their owner stays allowed.
  if (targetKey !== owner) {
    const row = ports.catalog.findWorkspaceRow(hostId, workspaceKey)
    if (row.exists && row.isArchived) {
      return { ok: false, code: 'workspace_archived' }
    }
  }
  const tabIds = [...new Set(requested.flatMap((tabId) => tabsPoppedOutWith(layout, tabId)))]
  // A bot's locked Home tab stays in the home's window; moving back to its owner stays allowed.
  if (targetKey !== owner && ports.catalog.isBotHomeTab) {
    const tabById = new Map(layout.tabs.map((tab) => [tab.id, tab]))
    if (
      tabIds.some((tabId) => {
        const tab = tabById.get(tabId)
        return tab !== undefined && ports.catalog.isBotHomeTab!(hostId, workspaceKey, tab)
      })
    ) {
      return { ok: false, code: 'invalid_target' }
    }
  }
  const grabbed = requested[0]!
  const shownId = params.asGroup
    ? ports.layout.activeTabOfGroup?.(ws, groupOfTab(layout, grabbed)!)
    : undefined
  const front =
    layout.tabs.find((tab) => tab.id === shownId) ?? layout.tabs.find((tab) => tab.id === grabbed)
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
          ...(opts.dropPoint ? { dropPoint: opts.dropPoint } : {}),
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
        return failMove(ctx, windowKey, createdWindow, 'target_failed')
      }
    }
    const read = state.readWorkspace
    // Re-validated after the wait: tabs closed meanwhile stay out of the move.
    const quiescing = present(ports, ws, tabIds).filter(
      (tabId) => ownerOfTab(state, read, ws, tabId) !== windowKey
    )
    if (quiescing.length === 0) {
      return present(ports, ws, tabIds).length > 0
        ? { ok: true, windowKey }
        : failMove(ctx, windowKey, createdWindow, 'commit_failed')
    }
    const held = await quiesceTabs(ctx, ws, quiescing, new Set([windowKey]))
    if (held.failedSources.length > 0) {
      finishHeld(ctx, held, held.transfers, false)
      reportQuiesceTabsFailure(ctx, ws, windowKey, held.transfers, held.failedSources)
      return failMove(ctx, windowKey, createdWindow, 'commit_failed')
    }
    let committed: Committed | { ok: false; code: 'workspace_archived' } = {
      ok: false,
      code: 'commit_failed'
    }
    // The receiver of a move back is the workspace's owner now, which may have changed during quiesce.
    let receiver = windowKey
    try {
      // And again after quiesce: the layout and the target may have changed while sources held input.
      const moving = present(ports, ws, quiescing)
      if (moving.length > 0) {
        if (targetKey === null || intoTabWindow) {
          const row = ports.catalog.findWorkspaceRow(hostId, workspaceKey)
          if (row.exists && row.isArchived) {
            committed = { ok: false, code: 'workspace_archived' }
          } else if (targetKey === null) {
            committed = await popOut(ctx, ws, hostId, workspaceKey, moving, windowKey, held)
          } else {
            committed = await moveIntoTabWindow(ctx, ws, moving, windowKey, held, params.asGroup)
          }
        } else {
          receiver = ownerOfWorkspace(state, ws)
          committed = await moveBack(ctx, ws, moving, held, 'release', params.asGroup)
        }
      }
    } finally {
      finishHeld(ctx, held, held.transfers, committed.ok)
    }
    if (!committed.ok) {
      if (committed.code === 'commit_failed') {
        // The callers count on this notice; a late or stopped host refuses the layout write.
        reportTabsMoveFailure(ctx, ws, windowKey, held.transfers, 'layout_write_refused')
      }
      return failMove(ctx, windowKey, createdWindow, committed.code)
    }
    if (showsArrival(opts, targetKey === null)) {
      showInFront(ctx, { hostId, workspaceKey }, receiver, front)
    }
    if (state.claimsByWindow.has(receiver)) {
      presentArrival(state, ports, receiver, opts)
    }
    return { ok: true, windowKey: receiver }
  } finally {
    state.unlockWorkspaces([ws])
  }
}

/** The tabs of `tabIds` still in the workspace's layout. */
function present(
  ports: GroupTransferContext['ports'],
  ws: WorkspaceIdentity,
  tabIds: readonly string[]
): string[] {
  const layout = ports.layout.readWorkspace?.(ws)
  return layout ? tabIds.filter((tabId) => groupOfTab(layout, tabId) !== undefined) : []
}

/** A failed move closes the window it opened (it holds nothing). */
function failMove(
  ctx: GroupTransferContext,
  windowKey: string,
  createdWindow: boolean,
  code: 'commit_failed' | 'target_failed' | 'workspace_archived'
): ClaimResult {
  if (createdWindow && !ctx.state.claimsByWindow.has(windowKey)) {
    ctx.ports.windows.destroyWindow(windowKey)
  }
  return { ok: false, code }
}

/** A whole group is claimed as it is; a tab sharing its strip is split off beside it first. */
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
      split: splitSelectionOf(groupId)
    }
  })
  const assign =
    (groupId: string, returnTo?: GroupWindowClaim['returnTo']) =>
    (current: readonly WindowClaims[]) =>
      assignWindowClaim(current, windowKey, groupClaim(hostId, workspaceKey, groupId, returnTo))
  let groupId: string | undefined
  if (source.tabOrder.every((id) => tabIds.includes(id))) {
    groupId = source.id
    const returnTo = returnToOf(ctx.state, ws, layout, source.id)
    const claimed = await runCommit(ctx, ws, null, assign(source.id, returnTo), held, 'claim', {
      targetView: () => targetView(source.id),
      liveTarget: windowKey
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
      { targetView: () => (groupId ? targetView(groupId) : undefined), liveTarget: windowKey }
    )
    if (!split.ok || !groupId) {
      return split.ok ? { ok: false, code: 'commit_failed' } : split
    }
  }
  return joinGroup(ctx, ws, workspaceKey, groupId, tabIds, held, windowKey)
}
