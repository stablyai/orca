// Layout commands from windows and clients that touch a split workspace: S6 transfers and S7 claim joins.

import { joinAnchorGroupClaim } from '../../../shared/window-ownership/window-group-claims'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { LayoutClientVisibility } from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type {
  LayoutApplyReply,
  LayoutCommandResult
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { OwnershipMoveFailedRetry } from '../../../shared/window-ownership/window-ownership-contracts'
import {
  claimedGroupsOf,
  createClosingBrowserPageCommitGuard,
  finishHeld,
  noClaimChange,
  ownerOfWorkspace,
  quiesceTabs,
  reportQuiesceTabsFailure,
  runCommit,
  type GroupLayoutCommand,
  type Committed,
  type GroupTransferContext
} from './window-group-commit'

/** The tabs a cross-owner command moves, whose panes hold input during the transfer. */
export function movedTabIdsOf(command: GroupLayoutCommand): string[] {
  if (command.type === 'moveTabs') {
    return command.moves.map((move) => move.tabId)
  }
  if (command.type === 'moveTabToWorkspace') {
    return command.tabs.map((tab) => tab.tabId)
  }
  return MOVES_ONE_TAB.has(command.type) && 'tabId' in command && command.tabId
    ? [command.tabId]
    : []
}

const MOVES_ONE_TAB = new Set<GroupLayoutCommand['type']>([
  'moveTab',
  'movePane',
  'movePaneToNewTab',
  'splitGroup'
])

/** The group a command makes a new group beside (S7), if any. */
export function splitAnchorOf(command: GroupLayoutCommand): string | undefined {
  if (command.type === 'splitGroup') {
    return command.besideGroupId
  }
  if (command.type === 'createEmptyGroup') {
    return command.split.besideGroupId
  }
  return 'split' in command && command.split && 'besideGroupId' in command.split
    ? command.split.besideGroupId
    : undefined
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
  const { state, ports } = ctx
  if (state.isTransferring(ws)) {
    return BUSY
  }
  const anchorOf = () => {
    const anchorId = splitAnchorOf(command)
    const holder = anchorId ? state.appliedGroups.get(ws)?.get(anchorId) : undefined
    return holder
      ? claimedGroupsOf(state, holder).find((claim) => claim.groupId === anchorId)
      : undefined
  }
  // The window the command gives tabs to; it must outlive the quiesce.
  const destinationOf = (): string | undefined => {
    const groupId = 'toGroupId' in command ? command.toGroupId : splitAnchorOf(command)
    const holder = groupId ? state.appliedGroups.get(ws)?.get(groupId) : undefined
    return holder ?? undefined
  }
  const destination = destinationOf()
  state.lockWorkspaces([ws])
  try {
    const moved = crossesOwners ? movedTabIdsOf(command) : []
    const targetWindowKey = destination ?? ownerOfWorkspace(state, ws)
    const retry: OwnershipMoveFailedRetry | undefined =
      moved.length > 0
        ? {
            kind: 'moveTabs',
            workspace: ws,
            tabIds: moved,
            target: { windowKey: targetWindowKey }
          }
        : undefined
    const held = await quiesceTabs(ctx, ws, moved, new Set())
    if (held.failedSources.length > 0) {
      finishHeld(ctx, held, held.transfers, false)
      reportQuiesceTabsFailure(ctx, ws, targetWindowKey, held.transfers, held.failedSources, retry)
      return BUSY
    }
    let committed: Committed & { reply?: LayoutApplyReply } = { ok: false, code: 'commit_failed' }
    try {
      // Re-validated after quiesce: a destination that closed or changed hands meanwhile refuses.
      if (destination === destinationOf() && (!destination || ports.windows.isLive(destination))) {
        const anchor = anchorOf()
        const canCloseWindows = createClosingBrowserPageCommitGuard(
          ctx,
          ws,
          targetWindowKey,
          held.closingSources,
          { retry, allSources: held.transfers.map((t) => t.windowKey), movingTabIds: moved }
        )
        committed = await runCommit(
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
          {
            ...(visibility ? { visibility } : {}),
            ...(destination ? { liveTarget: destination } : {}),
            ...(canCloseWindows ? { canCloseWindows } : {})
          }
        )
      }
    } finally {
      finishHeld(ctx, held, held.transfers, committed.ok)
    }
    if (!committed.ok) {
      // The sender redraws from main's next frame.
      return committed.reply && !committed.reply.ok ? committed.reply : BUSY
    }
    return committed.reply ?? BUSY
  } finally {
    state.unlockWorkspaces([ws])
  }
}
