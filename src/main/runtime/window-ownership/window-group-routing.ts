// Layout commands from windows and clients that touch a split workspace: S6 transfers and S7 claim joins.

import { joinAnchorGroupClaim } from '../../../shared/window-ownership/window-group-claims'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type {
  LayoutCommand,
  LayoutCommandResult
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import {
  claimedGroupsOf,
  finishHeld,
  noClaimChange,
  quiesceTabs,
  runCommit,
  type GroupTransferContext
} from './window-group-commit'

/** The tabs a cross-owner command moves, whose panes hold input during the transfer. */
export function movedTabIdsOf(command: LayoutCommand): string[] {
  switch (command.type) {
    case 'moveTab':
    case 'movePane':
    case 'movePaneToNewTab':
    case 'splitGroup':
      return [command.tabId]
    case 'moveTabs':
      return command.moves.map((move) => move.tabId)
    case 'moveTabToWorkspace':
      return command.tabs.map((tab) => tab.tabId)
    default:
      return []
  }
}

/** The group a command makes a new group beside (S7), if any. */
export function splitAnchorOf(command: LayoutCommand): string | undefined {
  switch (command.type) {
    case 'splitGroup':
      return command.besideGroupId
    case 'createEmptyGroup':
      return command.split.besideGroupId
    case 'createTerminalTab':
    case 'openEditorTab':
    case 'openSimulatorTab':
    case 'openBrowserTab':
    case 'openAgentSessionTab':
    case 'openRoomTab':
      return command.split?.besideGroupId
    default:
      return undefined
  }
}

export async function executeCrossOwnerLayoutCommand(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  command: LayoutCommand,
  movedTabIds: readonly string[]
): Promise<
  { ok: true; result: LayoutCommandResult } | { ok: false; code: 'busy' | 'commit_failed' }
> {
  if (ctx.state.isTransferring(ws)) {
    return { ok: false, code: 'busy' }
  }
  ctx.state.lockWorkspaces([ws])
  try {
    const held = await quiesceTabs(ctx, ws, movedTabIds, new Set())
    const committed = await runCommit(ctx, ws, command, noClaimChange, held, 'claim')
    finishHeld(ctx, held, held.transfers, committed.ok)
    return committed.ok && committed.result
      ? { ok: true, result: committed.result }
      : { ok: false, code: 'commit_failed' }
  } finally {
    ctx.state.unlockWorkspaces([ws])
  }
}

/** S7: a group split beside a claimed group joins its claim, in the same write; a tab it moves is quiesced. */
export async function executeAnchoredSplit(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  command: LayoutCommand,
  anchorGroupId: string
): Promise<
  { ok: true; result: LayoutCommandResult } | { ok: false; code: 'busy' | 'commit_failed' }
> {
  const { state } = ctx
  const holder = state.appliedGroups.get(ws)?.get(anchorGroupId)
  const anchor = holder
    ? claimedGroupsOf(state, holder).find((claim) => claim.groupId === anchorGroupId)
    : undefined
  if (state.isTransferring(ws)) {
    return { ok: false, code: 'busy' }
  }
  state.lockWorkspaces([ws])
  try {
    const held = await quiesceTabs(ctx, ws, movedTabIdsOf(command), new Set(holder ? [holder] : []))
    const committed = await runCommit(
      ctx,
      ws,
      command,
      (windows, result) =>
        anchor && result?.groupId && result.groupId !== anchorGroupId
          ? joinAnchorGroupClaim(windows, anchor, result.groupId)
          : noClaimChange(windows),
      held,
      'claim'
    )
    finishHeld(ctx, held, held.transfers, committed.ok)
    return committed.ok && committed.result
      ? { ok: true, result: committed.result }
      : { ok: false, code: 'commit_failed' }
  } finally {
    state.unlockWorkspaces([ws])
  }
}
