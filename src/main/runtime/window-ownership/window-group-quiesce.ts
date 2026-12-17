// Quiesce and held-input settlement for tab/group transfers (§6.1 step 2).

import { randomUUID } from 'node:crypto'
import {
  isTabWindowClaims,
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { OwnershipMoveFailedRetry } from '../../../shared/window-ownership/window-ownership-contracts'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import {
  appendMainHeldPtyInput,
  settleHeldPtyInput,
  type MainHeldPtyInputSegment
} from '../../ipc/pty/delivery/pty-window-holder-bridge'
import { deliverHeldInputToCurrentOwners } from './window-ownership-commit'
import { ownerOfTab, ptyTabResolver } from './window-group-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export type GroupTransferContext = {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly quiesceTimeoutMs: number
  readonly targetReadyTimeoutMs: number
}

export type HeldInput = {
  readonly byPty: Map<string, MainHeldPtyInputSegment[]>
  readonly delivered: Set<string>
}

export type QuiesceTabsFailure = {
  readonly windowKey: string
  readonly reason: 'release_timeout' | 'draft_flush_incomplete' | 'unsaved_browser_page'
}

function isClosingTabWindow(
  state: WindowOwnershipState,
  ws: WorkspaceIdentity,
  windowKey: string,
  moving: ReadonlySet<string>,
  layout: WorkspaceLayout | undefined
): boolean {
  if (!layout || windowKey === MAIN_WINDOW_KEY) {
    return false
  }
  const claims = state.claimsByWindow.get(windowKey)
  if (!claims || claims.length === 0 || !isTabWindowClaims(claims)) {
    return false
  }
  for (const claim of claims) {
    if (claim.kind !== 'group' || workspaceIdentityOf(claim.hostId, claim.workspaceKey) !== ws) {
      return false
    }
    const group = layout.groups.find((g) => g.id === claim.groupId)
    if (group && group.tabOrder.some((id) => !moving.has(id))) {
      return false
    }
  }
  return true
}

export type QuiesceTabsOptions = {
  readonly discardUnsavedBrowserPages?: boolean
  readonly closingWindows?: ReadonlySet<string>
}

/** Quiesce each live window that holds some of `tabIds` now (§6.1 step 2): only their panes hold input. */
export async function quiesceTabs(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  tabIds: readonly string[],
  skipWindows: ReadonlySet<string>,
  options?: QuiesceTabsOptions
): Promise<
  HeldInput & {
    readonly transfers: { windowKey: string; transferId: string }[]
    readonly failedSources: QuiesceTabsFailure[]
    readonly closingSources: ReadonlySet<string>
  }
> {
  const { state, ports } = ctx
  const read = state.readWorkspace
  const sources = new Set(tabIds.map((tabId) => ownerOfTab(state, read, ws, tabId)))
  const byPty = new Map<string, MainHeldPtyInputSegment[]>()
  const transfers: { windowKey: string; transferId: string }[] = []
  const failedSources: QuiesceTabsFailure[] = []
  const closingSources = new Set<string>()
  const moving = new Set(tabIds)
  const layout = read(ws)
  const tabOf = ptyTabResolver(state, layout)
  const checkProtected = options?.discardUnsavedBrowserPages !== true
  await Promise.all(
    [...sources].map(async (windowKey) => {
      if (skipWindows.has(windowKey) || !ports.windows.isLive(windowKey)) {
        return
      }
      const closing =
        options?.closingWindows?.has(windowKey) === true ||
        isClosingTabWindow(state, ws, windowKey, moving, layout)
      if (closing) {
        closingSources.add(windowKey)
        // A tab window whose last tabs are leaving will be destroyed at commit; protect unsaved client-hosted pages first.
        if (
          checkProtected &&
          ports.windows.hasProtectedClientPages &&
          (await ports.windows.hasProtectedClientPages(windowKey))
        ) {
          failedSources.push({ windowKey, reason: 'unsaved_browser_page' })
          return
        }
      }
      const transferId = randomUUID()
      transfers.push({ windowKey, transferId })
      try {
        const response = await ports.windows.requestRelease(
          windowKey,
          { transferId, workspaces: [ws], tabIds },
          ctx.quiesceTimeoutMs
        )
        if (!response) {
          if (ports.windows.isLive(windowKey)) {
            failedSources.push({ windowKey, reason: 'release_timeout' })
          }
          return
        }
        for (const [ptyId, segments] of Object.entries(response.heldInput)) {
          const tabId = tabOf(ptyId)
          // A window that holds its whole workspace may answer for unmoved panes too (R5).
          if (
            segments.length > 0 &&
            state.workspaceByPty.get(ptyId) === ws &&
            tabId &&
            moving.has(tabId)
          ) {
            appendMainHeldPtyInput(byPty, ptyId, segments)
          } else {
            settleHeldPtyInput(segments, false)
          }
        }
        if (response.flushIncomplete && ports.windows.isLive(windowKey)) {
          failedSources.push({ windowKey, reason: 'draft_flush_incomplete' })
        } else if (checkProtected && ports.windows.isLive(windowKey)) {
          // Re-evaluate closing state after requestRelease in case another tab in this window closed mid-move.
          const closingNow = closing || isClosingTabWindow(state, ws, windowKey, moving, read(ws))
          if (closingNow) {
            closingSources.add(windowKey)
            const syncProtected = ports.windows.hasSyncProtectedClientPages?.(windowKey) === true
            const asyncProtected =
              !syncProtected &&
              ports.windows.hasProtectedClientPages !== undefined &&
              (await ports.windows.hasProtectedClientPages(windowKey))
            if (syncProtected || asyncProtected) {
              failedSources.push({ windowKey, reason: 'unsaved_browser_page' })
            }
          }
        }
      } catch {
        // A crashed or closing source skips quiesce; a live source that fails aborts.
        if (ports.windows.isLive(windowKey)) {
          failedSources.push({ windowKey, reason: 'release_timeout' })
        }
      }
    })
  )
  return { byPty, delivered: new Set(), transfers, failedSources, closingSources }
}

/** Synchronous pre-commit guard checking closing windows (including any emptied mid-move) and notifying all sources. */
export function createClosingBrowserPageCommitGuard(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  targetWindowKey: string,
  closingSources: ReadonlySet<string>,
  options?: {
    readonly discardUnsavedBrowserPages?: boolean
    readonly retry?: OwnershipMoveFailedRetry
    readonly allSources?: readonly string[]
    readonly movingTabIds?: readonly string[]
  }
): ((windowsToClose: readonly string[]) => boolean) | undefined {
  if (
    options?.discardUnsavedBrowserPages === true ||
    !ctx.ports.windows.hasSyncProtectedClientPages
  ) {
    return undefined
  }
  return (windowsToClose) => {
    const candidates = new Set([...closingSources, ...windowsToClose])
    if (options?.movingTabIds && options.movingTabIds.length > 0) {
      const moving = new Set(options.movingTabIds)
      const layout = ctx.state.readWorkspace(ws)
      for (const source of options.allSources ?? []) {
        if (isClosingTabWindow(ctx.state, ws, source, moving, layout)) {
          candidates.add(source)
        }
      }
    }
    const protectedSources: string[] = []
    for (const source of candidates) {
      if (
        source !== MAIN_WINDOW_KEY &&
        ctx.ports.windows.isLive(source) &&
        ctx.ports.windows.hasSyncProtectedClientPages?.(source)
      ) {
        protectedSources.push(source)
      }
    }
    if (protectedSources.length === 0) {
      return true
    }
    const protectedSet = new Set(protectedSources)
    const notifySources = new Set([...protectedSources, ...(options?.allSources ?? [])])
    for (const source of notifySources) {
      if (!ctx.ports.windows.isLive(source)) {
        continue
      }
      const isProtected = protectedSet.has(source)
      ctx.ports.windows.sendMoveFailed(source, {
        workspaces: [ws],
        targetWindowKey,
        reason: isProtected ? 'unsaved_browser_page' : 'other_window_unsaved_browser_page',
        ...(isProtected && options?.retry ? { retry: options.retry } : {})
      })
    }
    return false
  }
}

export function reportQuiesceTabsFailure(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  targetWindowKey: string,
  transfers: readonly { windowKey: string }[],
  failedSources: readonly QuiesceTabsFailure[],
  retry?: OwnershipMoveFailedRetry
): void {
  const reason = failedSources[0]?.reason ?? 'release_timeout'
  const reasonBySource = new Map(
    failedSources.map((failure) => [failure.windowKey, failure.reason])
  )
  const sources = new Set([
    ...failedSources.map((failure) => failure.windowKey),
    ...transfers.map((transfer) => transfer.windowKey)
  ])
  for (const source of sources) {
    if (!ctx.ports.windows.isLive(source)) {
      continue
    }
    const sourceReason =
      reasonBySource.get(source) ??
      (reason === 'unsaved_browser_page' ? 'other_window_unsaved_browser_page' : reason)
    ctx.ports.windows.sendMoveFailed(source, {
      workspaces: [ws],
      targetWindowKey,
      reason: sourceReason,
      ...(sourceReason === 'unsaved_browser_page' && retry ? { retry } : {})
    })
  }
}

export function finishHeld(
  ctx: GroupTransferContext,
  held: HeldInput,
  transfers: readonly { windowKey: string; transferId: string }[],
  ok: boolean
): void {
  deliverHeldInputToCurrentOwners(ctx.state, ctx.ports, held.byPty, held.delivered)
  if (!ok) {
    for (const { windowKey, transferId } of transfers) {
      if (ctx.ports.windows.isLive(windowKey)) {
        ctx.ports.windows.notifyReleaseAborted(windowKey, transferId)
      }
    }
  }
}
