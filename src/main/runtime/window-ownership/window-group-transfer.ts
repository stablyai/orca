// Tab and group moves between the windows of one workspace (§6.1, §6.3): a new tab window, an existing one, or back.

import { randomUUID } from 'node:crypto'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  isTabWindowClaims,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { tabsPoppedOutWith } from '../../../shared/window-ownership/window-group-layout-moves'
import type {
  ClaimOptions,
  ClaimResult,
  ClaimTarget,
  OwnershipMoveFailedRetry
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  createClosingBrowserPageCommitGuard,
  finishHeld,
  groupClaim,
  ownerOfWorkspace,
  quiesceTabs,
  reportQuiesceTabsFailure,
  type Committed,
  type GroupTransferContext
} from './window-group-commit'
import { groupOfTab, ownerOfTab } from './window-group-ownership'
import { moveIntoTabWindow, popOut } from './window-group-join'
import { moveBack } from './window-group-release'

export type TabsMoveParams = {
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly tabIds: readonly string[]
  readonly target: ClaimTarget
  readonly opts: ClaimOptions
  readonly discardUnsavedBrowserPages?: boolean
  readonly retryOverride?: OwnershipMoveFailedRetry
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
  if (
    !layout ||
    params.tabIds.length === 0 ||
    params.tabIds.some((tabId) => groupOfTab(layout, tabId) === undefined)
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
  // S9: a tab moves only between the windows of its workspace.
  if (targetKey !== null && targetKey !== owner && !intoTabWindow) {
    return { ok: false, code: 'invalid_target' }
  }
  if (state.isTransferring(ws)) {
    return { ok: false, code: 'busy' }
  }
  // W16: archived workspaces are not claim targets; moving tabs back to their owner stays allowed.
  if (targetKey !== owner) {
    const row = ports.catalog.findWorkspaceRow(hostId, workspaceKey)
    if (row.exists && row.isArchived) {
      return { ok: false, code: 'workspace_archived' }
    }
  }
  const tabIds = [...new Set(params.tabIds.flatMap((tabId) => tabsPoppedOutWith(layout, tabId)))]
  // B7: a bot's locked Home tab stays in the home's window; moving back to its owner stays allowed.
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
    const discardUnsaved =
      params.discardUnsavedBrowserPages === true || params.opts.discardUnsavedBrowserPages === true
    const retryFor = (ids: readonly string[]): OwnershipMoveFailedRetry =>
      params.retryOverride ?? {
        kind: 'moveTabs',
        workspace: ws,
        tabIds: ids,
        target: params.target
      }
    const held = await quiesceTabs(ctx, ws, quiescing, new Set([windowKey]), {
      discardUnsavedBrowserPages: discardUnsaved
    })
    if (held.failedSources.length > 0) {
      finishHeld(ctx, held, held.transfers, false)
      reportQuiesceTabsFailure(
        ctx,
        ws,
        windowKey,
        held.transfers,
        held.failedSources,
        retryFor(quiescing)
      )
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
        const targetForNotice =
          targetKey === null || intoTabWindow ? windowKey : ownerOfWorkspace(state, ws)
        const canCloseWindows = createClosingBrowserPageCommitGuard(
          ctx,
          ws,
          targetForNotice,
          held.closingSources,
          {
            discardUnsavedBrowserPages: discardUnsaved,
            retry: retryFor(moving),
            allSources: held.transfers.map((t) => t.windowKey),
            movingTabIds: moving
          }
        )
        if (targetKey === null || intoTabWindow) {
          const row = ports.catalog.findWorkspaceRow(hostId, workspaceKey)
          if (row.exists && row.isArchived) {
            committed = { ok: false, code: 'workspace_archived' }
          } else if (targetKey === null) {
            committed = await popOut(ctx, {
              ws,
              hostId,
              workspaceKey,
              tabIds: moving,
              windowKey,
              held,
              canCloseWindows
            })
          } else {
            committed = await moveIntoTabWindow(ctx, ws, moving, windowKey, held, canCloseWindows)
          }
        } else {
          receiver = ownerOfWorkspace(state, ws)
          const extra = canCloseWindows ? { canCloseWindows } : {}
          committed = await moveBack(ctx, ws, moving, held, 'release', extra)
        }
      }
    } finally {
      finishHeld(ctx, held, held.transfers, committed.ok)
    }
    if (!committed.ok) {
      return failMove(ctx, windowKey, createdWindow, committed.code)
    }
    if (!state.frozenForQuit && state.claimsByWindow.has(receiver)) {
      ports.windows.focusWindow(receiver, opts.cause === 'user' ? 'focus' : 'show-inactive')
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
