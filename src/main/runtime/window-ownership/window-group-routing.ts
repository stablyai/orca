// Layout commands from windows and clients that touch a split workspace: transfers across owners and claim joins.

import {
  clearGroupReturnTo,
  joinAnchorGroupClaim,
  updateGroupReturnToAnchors
} from '../../../shared/window-ownership/window-group-claims'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import { rewriteFoldedRemoteMoveTab } from '../../../shared/workspace-layout/client-views/fold-popped-out-groups'
import type { LayoutClientVisibility } from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type {
  LayoutApplyReply,
  LayoutCommandResult
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import {
  claimedGroupsOf,
  finishHeld,
  noClaimChange,
  quiesceTabs,
  reportQuiesceTabsFailure,
  runCommit,
  type GroupLayoutCommand,
  type Committed,
  type GroupTransferContext
} from './window-group-commit'
import { poppedOutGroupFoldsOf } from './window-group-ownership'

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

/** The group a command makes a new group beside, if any. */
export function splitAnchorOf(command: GroupLayoutCommand): string | undefined {
  if (command.type === 'splitGroup') {
    return command.besideGroupId
  }
  if (command.type === 'createEmptyGroup') {
    return command.split.besideGroupId
  }
  if (command.type === 'moveTabToWorkspace') {
    return command.splitSide && command.groupId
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
  if (command.type === 'splitGroup' || command.type === 'moveTabToWorkspace') {
    return result?.groupId
  }
  return splitAnchorOf(command) !== undefined && 'groupId' in command ? command.groupId : undefined
}

type FoldedRemoteMove = NonNullable<ReturnType<typeof rewriteFoldedRemoteMoveTab>>

const sameTabOrder = (left: readonly string[] | undefined, right: readonly string[]): boolean =>
  left !== undefined && left.length === right.length && left.every((id, i) => id === right[i])

/** Route a remote same-group moveTab across folded popped-out tabs to canonical order + updated returnTo anchors. */
export function routeFoldedRemoteMoveTab(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  layout: Pick<WorkspaceLayout, 'groups' | 'tabs'>,
  command: GroupLayoutCommand,
  visibility: LayoutClientVisibility | undefined,
  remoteFolded = false
): Promise<LayoutApplyReply> | null {
  if (!remoteFolded || visibility?.group !== undefined || command.type !== 'moveTab') {
    return null
  }
  const foldedMove = rewriteFoldedRemoteMoveTab(
    layout,
    poppedOutGroupFoldsOf(ctx.state, ws),
    command,
    visibility
  )
  // Pass undefined visibility so canonical coordinates are not re-translated as visible gaps.
  return foldedMove
    ? executeSplitWorkspaceCommand(ctx, ws, foldedMove.command, undefined, false, ws, foldedMove)
    : null
}

/** A busy transfer answers as a changed group set: the sender redraws from main's next frame and may retry. */
const BUSY: LayoutApplyReply = { ok: false, code: 'group_set_changed' }

/**
 * A command moving tabs across owners runs as a transfer (lock, quiesce the moved tabs, holders
 * re-resolved inside its write). A group it splits beside a claimed group joins that claim.
 */
export async function executeSplitWorkspaceCommand(
  ctx: GroupTransferContext,
  ws: WorkspaceIdentity,
  command: GroupLayoutCommand,
  visibility: LayoutClientVisibility | undefined,
  crossesOwners: boolean,
  /** Another workspace than `ws` for a tab moving there. */
  anchorWs: WorkspaceIdentity = ws,
  foldedMove?: FoldedRemoteMove
): Promise<LayoutApplyReply> {
  if (crossesOwners && command.type === 'movePaneToTab') {
    return { ok: false, code: 'window_not_owned' }
  }
  const { state, ports } = ctx
  if (state.isTransferring(ws) || state.isTransferring(anchorWs)) {
    return BUSY
  }
  const anchorOf = () => {
    const anchorId = splitAnchorOf(command)
    const holder = anchorId ? state.appliedGroups.get(anchorWs)?.get(anchorId) : undefined
    return holder
      ? claimedGroupsOf(state, holder).find((claim) => claim.groupId === anchorId)
      : undefined
  }
  // The window the command gives tabs to; it must outlive the quiesce.
  const destinationOf = (): string | undefined => {
    const groupId = 'toGroupId' in command ? command.toGroupId : splitAnchorOf(command)
    const holder = groupId ? state.appliedGroups.get(anchorWs)?.get(groupId) : undefined
    return holder ?? undefined
  }
  const destination = destinationOf()
  state.lockWorkspaces([ws])
  try {
    const moved = crossesOwners ? movedTabIdsOf(command) : []
    const held = await quiesceTabs(ctx, ws, moved, new Set())
    if (held.failedSources.length > 0) {
      finishHeld(ctx, held, held.transfers, false)
      reportQuiesceTabsFailure(ctx, ws, destination ?? '', held.transfers, held.failedSources)
      return BUSY
    }
    let committed: Committed & { reply?: LayoutApplyReply } = { ok: false, code: 'commit_failed' }
    let clearedReturnTo = false
    let updatedReturnTo = false
    const expectedFold = foldedMove?.expected
    const returnToUpdates = foldedMove?.returnToUpdates
    const matchesExpectedFold = (): boolean => {
      if (!expectedFold) {
        return true
      }
      const current = state.readWorkspace(ws)
      if (
        !sameTabOrder(
          current?.groups.find((entry) => entry.id === expectedFold.groupId)?.tabOrder,
          expectedFold.tabOrder
        )
      ) {
        return false
      }
      for (const [groupId, tabOrder] of expectedFold.foldedGroupTabs) {
        if (
          !sameTabOrder(current?.groups.find((entry) => entry.id === groupId)?.tabOrder, tabOrder)
        ) {
          return false
        }
      }
      return true
    }
    try {
      // Re-validated after quiesce: a destination that closed or changed hands meanwhile refuses.
      if (destination === destinationOf() && (!destination || ports.windows.isLive(destination))) {
        const anchor = anchorOf()
        committed = await runCommit(
          ctx,
          ws,
          command,
          (windows, result) => {
            if (returnToUpdates && returnToUpdates.size > 0) {
              const updated = updateGroupReturnToAnchors(windows, ws, returnToUpdates)
              updatedReturnTo = updated.affectedWindowKeys.length > 0
              return updated
            }
            const made = newGroupIdOf(command, result)
            if (anchor && made && made !== anchor.groupId) {
              return joinAnchorGroupClaim(windows, anchor, made)
            }
            if (
              !anchor &&
              command.type === 'splitGroup' &&
              made &&
              (visibility?.group === undefined || visibility.group(made))
            ) {
              const cleared = clearGroupReturnTo(windows, ws, made)
              clearedReturnTo = cleared.affectedWindowKeys.length > 0
              return cleared
            }
            return noClaimChange(windows)
          },
          held,
          'claim',
          {
            ...(visibility ? { visibility } : {}),
            ...(destination ? { liveTarget: destination } : {}),
            ...(expectedFold ? { beforeCommit: matchesExpectedFold } : {})
          }
        )
      }
    } finally {
      finishHeld(ctx, held, held.transfers, committed.ok)
    }
    if (committed.ok && (clearedReturnTo || updatedReturnTo)) {
      ports.layout.publishOwnerChange([ws])
    }
    if (!committed.ok) {
      // The sender redraws from main's next frame.
      return committed.reply && !committed.reply.ok ? committed.reply : BUSY
    }
    return committed.reply ?? BUSY
  } finally {
    state.unlockWorkspaces([ws])
    ctx.onUnlocked?.(ws)
  }
}
