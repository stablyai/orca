// Quiesce and held-input settlement for tab/group transfers.

import { randomUUID } from 'node:crypto'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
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
  readonly onUnlocked?: (ws: WorkspaceIdentity) => void
}

export type HeldInput = {
  readonly byPty: Map<string, MainHeldPtyInputSegment[]>
  readonly delivered: Set<string>
}

export type QuiesceTabsFailure = {
  readonly windowKey: string
  readonly reason: 'release_timeout' | 'draft_flush_incomplete'
}

/** Quiesce each live window that holds some of `tabIds` now: only their panes hold input. */
export async function quiesceTabs(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  tabIds: readonly string[],
  skipWindows: ReadonlySet<string>
): Promise<
  HeldInput & {
    readonly transfers: { windowKey: string; transferId: string }[]
    readonly failedSources: QuiesceTabsFailure[]
  }
> {
  const { state, ports } = ctx
  const read = state.readWorkspace
  const sources = new Set(tabIds.map((tabId) => ownerOfTab(state, read, ws, tabId)))
  const byPty = new Map<string, MainHeldPtyInputSegment[]>()
  const transfers: { windowKey: string; transferId: string }[] = []
  const failedSources: QuiesceTabsFailure[] = []
  const moving = new Set(tabIds)
  const tabOf = ptyTabResolver(state, read(ws))
  await Promise.all(
    [...sources].map(async (windowKey) => {
      if (skipWindows.has(windowKey) || !ports.windows.isLive(windowKey)) {
        return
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
          // A window that holds its whole workspace may answer for unmoved panes too.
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
        }
      } catch {
        // A crashed or closing source skips quiesce; a live source that fails aborts.
        if (ports.windows.isLive(windowKey)) {
          failedSources.push({ windowKey, reason: 'release_timeout' })
        }
      }
    })
  )
  return { byPty, delivered: new Set(), transfers, failedSources }
}

export function reportQuiesceTabsFailure(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  targetWindowKey: string,
  transfers: readonly { windowKey: string }[],
  failedSources: readonly QuiesceTabsFailure[]
): void {
  const reason = failedSources[0]?.reason ?? 'release_timeout'
  reportTabsMoveFailure(ctx, ws, targetWindowKey, [...failedSources, ...transfers], reason)
}

export function reportTabsMoveFailure(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  targetWindowKey: string,
  from: readonly { windowKey: string }[],
  reason: string
): void {
  for (const source of new Set(from.map(({ windowKey }) => windowKey))) {
    if (ctx.ports.windows.isLive(source)) {
      ctx.ports.windows.sendMoveFailed(source, {
        workspaces: [ws],
        targetWindowKey,
        reason
      })
    }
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
