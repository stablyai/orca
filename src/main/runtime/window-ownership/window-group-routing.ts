// Layout commands from windows and clients that touch a split workspace: S6 transfers and S7 claim joins.

import { joinAnchorGroupClaim } from '../../../shared/window-ownership/window-group-claims'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { LayoutClientVisibility } from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type {
  LayoutApplyReply,
  LayoutCommandResult
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import {
  claimedGroupsOf,
  finishHeld,
  noClaimChange,
  quiesceTabs,
  runCommit,
  type GroupLayoutCommand,
  type GroupTransferContext
} from './window-group-commit'

/** The tabs a cross-owner command moves, whose panes hold input during the transfer. */
export function movedTabIdsOf(command: GroupLayoutCommand): string[] {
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
export function splitAnchorOf(command: GroupLayoutCommand): string | undefined {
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

/** The group a split command made: main mints a split's, a window names an open's or an empty one's. */
function newGroupIdOf(
  command: GroupLayoutCommand,
  result: LayoutCommandResult | null
): string | undefined {
  if (command.type === 'splitGroup') {
    return result?.groupId
  }
  return splitAnchorOf(command) !== undefined && 'groupId' in command ? command.groupId : undefined
}

/** A busy transfer answers as a changed group set: the sender redraws from main's next frame and may retry. */
const BUSY: LayoutApplyReply = { ok: false, code: 'group_set_changed' }

/**
 * S6: a command moving tabs across owners runs as a transfer (lock, quiesce the moved tabs, holders
 * re-resolved inside its write). S7: a group it splits beside a claimed group joins that claim.
 */
export async function executeSplitWorkspaceCommand(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  command: GroupLayoutCommand,
  visibility: LayoutClientVisibility | undefined,
  crossesOwners: boolean
): Promise<LayoutApplyReply> {
  const { state } = ctx
  const anchorId = splitAnchorOf(command)
  const holder = anchorId ? state.appliedGroups.get(ws)?.get(anchorId) : undefined
  const anchor = holder
    ? claimedGroupsOf(state, holder).find((claim) => claim.groupId === anchorId)
    : undefined
  if (state.isTransferring(ws)) {
    return BUSY
  }
  state.lockWorkspaces([ws])
  try {
    const moved = crossesOwners ? movedTabIdsOf(command) : []
    const held = await quiesceTabs(ctx, ws, moved, new Set())
    const committed = await runCommit(
      ctx,
      ws,
      command,
      (windows, result) => {
        const made = newGroupIdOf(command, result)
        return anchor && made && made !== anchor.groupId
          ? joinAnchorGroupClaim(windows, anchor, made)
          : noClaimChange(windows)
      },
      held,
      'claim',
      visibility ? { visibility } : {}
    )
    finishHeld(ctx, held, held.transfers, committed.ok)
    return committed.reply ?? { ok: false, code: 'invalid_params' }
  } finally {
    state.unlockWorkspaces([ws])
  }
}
