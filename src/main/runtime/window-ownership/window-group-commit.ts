// The commit of a tab or group move: quiesce the moved tabs, then claims, holders and the layout write in one task.

import { randomUUID } from 'node:crypto'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WindowClaimMutationResult } from '../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  type GroupWindowClaim,
  type WindowClaims,
  type WindowOwnershipView,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { TransferReason } from '../../../shared/window-ownership/window-ownership-contracts'
import { EDITOR_KINDS } from '../../../shared/workspace-layout/editor-tabs/workspace-layout-workspace-move'
import type { LayoutClientVisibility } from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type {
  LayoutApplyReply,
  LayoutCommandResult
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import {
  commitOwnershipTransferSync,
  deliverHeldInputToCurrentOwners,
  layoutReaderOf
} from './window-ownership-commit'
import { ownerOfTab, ptyTabResolver, pruneMissingGroupClaims } from './window-group-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'

/** A command main applies inside a group commit; renames never move a tab. */
export type GroupLayoutCommand = Exclude<WindowLayoutCommand, { type: 'renameTabs' }>
import type { WindowOwnershipState } from './window-ownership-state'

export type GroupTransferContext = {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly quiesceTimeoutMs: number
  readonly targetReadyTimeoutMs: number
}

export type HeldInput = { readonly byPty: Map<string, string>; readonly delivered: Set<string> }

export type Committed = { ok: true } | { ok: false; code: 'commit_failed' | 'target_failed' }

export type CommitExtra = {
  /** The sender's share when a client's command runs as a transfer (S6/S7). */
  readonly visibility?: LayoutClientVisibility
  /** Read inside the commit, after `mutate` ran. */
  readonly targetView?: () =>
    | { readonly windowKey: string; readonly view: WindowOwnershipView }
    | undefined
  /** A window the commit gives tabs to: dead before or inside the write, nothing is written. */
  readonly liveTarget?: string
}

export function noClaimChange(windows: readonly WindowClaims[]): WindowClaimMutationResult {
  return { windows, windowsToClose: [], affectedWindowKeys: [] }
}

export function ownerOfWorkspace(state: WindowOwnershipState, ws: WorkspaceIdentity): string {
  return state.applied.get(ws) ?? MAIN_WINDOW_KEY
}

export function claimedGroupsOf(
  state: WindowOwnershipState,
  windowKey: string
): GroupWindowClaim[] {
  return (state.claimsByWindow.get(windowKey) ?? []).filter(
    (claim): claim is GroupWindowClaim => claim.kind === 'group'
  )
}

/** The group a move into a tab window lands in: its active group, else its first held group. */
export function activeGroupOf(
  state: WindowOwnershipState,
  windowKey: string,
  layout: WorkspaceLayout
) {
  const held = new Set(claimedGroupsOf(state, windowKey).map((claim) => claim.groupId))
  const active = state.viewsByWindow.get(windowKey)?.split?.activeGroupId
  if (active && held.has(active) && layout.groups.some((group) => group.id === active)) {
    return active
  }
  return layout.groups.find((group) => held.has(group.id))?.id
}

/** Quiesce each live window that holds some of `tabIds` now (§6.1 step 2): only their panes hold input. */
export async function quiesceTabs(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  tabIds: readonly string[],
  skipWindows: ReadonlySet<string>
): Promise<HeldInput & { readonly transfers: { windowKey: string; transferId: string }[] }> {
  const { state, ports } = ctx
  const read = layoutReaderOf(ports)
  const sources = new Set(tabIds.map((tabId) => ownerOfTab(state, read, ws, tabId)))
  const byPty = new Map<string, string>()
  const transfers: { windowKey: string; transferId: string }[] = []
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
        for (const [ptyId, text] of Object.entries(response?.heldInput ?? {})) {
          const tabId = tabOf(ptyId)
          // A window that holds its whole workspace may answer for unmoved panes too (R5).
          if (text && state.workspaceByPty.get(ptyId) === ws && tabId && moving.has(tabId)) {
            byPty.set(ptyId, (byPty.get(ptyId) ?? '') + text)
          }
        }
      } catch {
        // A crashed or closing source skips quiesce, as in a workspace move.
      }
    })
  )
  return { byPty, delivered: new Set(), transfers }
}

/**
 * The commit run inside a layout write (or alone when nothing in the layout moves): re-applies `mutate`
 * to the live claims, prunes claims on groups the write removed (S5), and re-resolves this workspace's
 * holders against the written layout. Never throws: a throw inside a layout write freezes saving.
 */
function commitGroups(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  written: WorkspaceLayout | undefined,
  mutate: (current: readonly WindowClaims[]) => WindowClaimMutationResult,
  held: HeldInput,
  reason: TransferReason,
  extra: CommitExtra & { insideLayoutWrite: boolean }
): Committed {
  const { state, ports } = ctx
  const previousRead = state.readWorkspace
  const layouts = new Map<WorkspaceIdentity, WorkspaceLayout>()
  if (written) {
    layouts.set(ws, written)
    // The stream's cache still holds the pre-write layout until the write ends.
    state.readWorkspace = (key) => (key === ws ? written : previousRead(key))
  }
  try {
    const result = commitOwnershipTransferSync({
      state,
      ports: written ? withLayoutRead(ports, ws, written) : ports,
      mutate: (current) => {
        const mutated = mutate(current)
        const pruned = pruneMissingGroupClaims(mutated.windows, layouts)
        return {
          windows: pruned.windows,
          windowsToClose: [...new Set([...mutated.windowsToClose, ...pruned.windowsToClose])],
          affectedWindowKeys: [
            ...new Set([...mutated.affectedWindowKeys, ...pruned.affectedWindowKeys])
          ]
        }
      },
      heldInputByPty: held.byPty,
      deliveredHeldPtys: held.delivered,
      reason,
      insideLayoutWrite: extra.insideLayoutWrite,
      forceHolderSync: [ws],
      ...(extra.liveTarget ? { requiredLiveTargetWindowKey: extra.liveTarget } : {}),
      ...(extra.targetView ? { resolveTargetView: extra.targetView } : {})
    })
    if (result.ok) {
      return { ok: true }
    }
    return { ok: false, code: result.code === 'target_failed' ? 'target_failed' : 'commit_failed' }
  } catch (error) {
    console.warn('[window-ownership] group commit failed:', error)
    return { ok: false, code: 'commit_failed' }
  } finally {
    state.readWorkspace = previousRead
  }
}

function withLayoutRead(
  ports: WindowOwnershipPorts,
  ws: WorkspaceIdentity,
  written: WorkspaceLayout
): WindowOwnershipPorts {
  const read = ports.layout.readWorkspace
  return {
    ...ports,
    layout: {
      ...ports.layout,
      readWorkspace: (key) => (key === ws ? written : read?.(key))
    }
  }
}

/** Apply `command` with the ownership commit inside its write; no command commits claims alone. */
export async function runCommit(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  command: GroupLayoutCommand | null,
  mutate: (
    current: readonly WindowClaims[],
    result: LayoutCommandResult | null
  ) => WindowClaimMutationResult,
  held: HeldInput,
  reason: TransferReason,
  extra: CommitExtra = {}
): Promise<Committed & { result?: LayoutCommandResult; reply?: LayoutApplyReply }> {
  if (!command) {
    return commitGroups(ctx, ws, undefined, (current) => mutate(current, null), held, reason, {
      ...extra,
      insideLayoutWrite: false
    })
  }
  const apply = ctx.ports.layout.applyInCommit
  if (!apply) {
    return { ok: false, code: 'commit_failed' }
  }
  // Re-validated after every wait: a target that died during quiesce gets nothing written.
  if (extra.liveTarget && !ctx.ports.windows.isLive(extra.liveTarget)) {
    return { ok: false, code: 'target_failed' }
  }
  let committed: Committed | undefined
  const reply = await apply(
    ws,
    command,
    // Layout, claims and holders change together: a failed commit vetoes the write.
    (result, written) => {
      committed = commitGroups(
        ctx,
        ws,
        written,
        (current) => mutate(current, result),
        held,
        reason,
        {
          ...extra,
          insideLayoutWrite: true
        }
      )
      return committed.ok
    },
    extra.visibility
  )
  if (!reply.ok) {
    return { ok: false, code: committed?.ok === false ? committed.code : 'commit_failed', reply }
  }
  const result = reply.result
  // A write that changed nothing publishes no frame, so the commit runs (and publishes) on its own.
  committed ??= commitGroups(
    ctx,
    ws,
    undefined,
    (current) => mutate(current, result),
    held,
    reason,
    {
      ...extra,
      insideLayoutWrite: false
    }
  )
  return { ...committed, reply, result }
}

export function groupClaim(
  hostId: ExecutionHostId,
  workspaceKey: string,
  groupId: string,
  returnTo?: GroupWindowClaim['returnTo']
): GroupWindowClaim {
  return {
    kind: 'group',
    hostId,
    workspaceKey,
    groupId,
    ...(returnTo ? { returnTo } : {})
  }
}

/** Steps that keep `tabIds` in order, the first after `afterTabId` (null: first; absent: at the end). */
export function moveSteps(tabIds: readonly string[], afterTabId?: string | null) {
  return tabIds.map((tabId, index) => {
    const after = index === 0 ? afterTabId : tabIds[index - 1]
    return after === undefined
      ? { tabId, index: Number.MAX_SAFE_INTEGER }
      : { tabId, index: Number.MAX_SAFE_INTEGER, afterTabId: after }
  })
}

/** A group shows one tab per file and kind; such a tab cannot join it and stays where it is. */
export function joinable(
  layout: WorkspaceLayout,
  groupId: string,
  tabIds: readonly string[]
): string[] {
  const shown = new Set<string>()
  for (const id of layout.groups.find((group) => group.id === groupId)?.tabOrder ?? []) {
    const tab = layout.tabs.find((candidate) => candidate.id === id)
    if (tab && EDITOR_KINDS.has(tab.kind)) {
      shown.add(`${tab.kind}\0${tab.entityId}`)
    }
  }
  return tabIds.filter((id) => {
    const tab = layout.tabs.find((candidate) => candidate.id === id)
    if (!tab || !EDITOR_KINDS.has(tab.kind)) {
      return true
    }
    const key = `${tab.kind}\0${tab.entityId}`
    if (shown.has(key)) {
      return false
    }
    shown.add(key)
    return true
  })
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
