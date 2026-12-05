import { shallow } from 'zustand/shallow'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  selectLiveAgentStatusEntriesForWorktree,
  selectTerminalLayoutsForWorktree
} from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
import {
  selectLivePtyIdsForWorktree,
  selectRuntimePaneTitlesForWorktree
} from '@/components/sidebar/workspace-card/activity/worktree-card-status-inputs'
import {
  deriveSiblingWorktreeSendTargets,
  type SiblingNotesSendAgentTarget
} from '@/lib/agent-session/messaging/bot-family-notes-send-targets'
import { selectSendApprovalGuardEnvironmentIds } from '@/runtime/hosts/capabilities/send-approval-guard-hosts'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'

export type SiblingTargetRow = {
  target: SiblingNotesSendAgentTarget
  dotState: 'working' | 'waiting' | 'permission' | 'idle'
}

export function createExtraWorktreesSelector(idsKey: string): (state: AppState) => Worktree[] {
  const ids = idsKey ? idsKey.split('\n') : []
  let previous: Worktree[] = []
  return (state: AppState) => {
    if (ids.length === 0) {
      if (previous.length !== 0) {
        previous = []
      }
      return previous
    }
    const next = ids.flatMap((id) => {
      const wt = selectKnownWorktreeById(state, id)
      return wt ? [wt] : []
    })
    if (next.length === previous.length && next.every((wt, idx) => wt === previous[idx])) {
      return previous
    }
    previous = next
    return previous
  }
}

export function createSiblingTargetsSelector(
  siblingWorktrees: readonly Worktree[],
  chatNames: StructuredChatTabNames
): (state: AppState, statuses: RuntimeStatuses) => SiblingTargetRow[] {
  let inputs: unknown[] = []
  let previous: SiblingTargetRow[] = []
  return (state: AppState, statuses: RuntimeStatuses) => {
    const guardIds = selectSendApprovalGuardEnvironmentIds(statuses)
    const nextInputs: unknown[] = [guardIds, state.agentStatusEpoch, chatNames]
    for (const sibling of siblingWorktrees) {
      nextInputs.push(
        state.tabsByWorktree[sibling.id],
        state.unifiedTabsByWorktree[sibling.id],
        selectLiveAgentStatusEntriesForWorktree(state, sibling.id),
        selectTerminalLayoutsForWorktree(state, sibling.id),
        selectLivePtyIdsForWorktree(state, sibling.id),
        selectRuntimePaneTitlesForWorktree(state, sibling.id)
      )
    }
    if (shallow(inputs, nextInputs)) {
      return previous
    }
    inputs = nextInputs
    const derived = deriveSiblingWorktreeSendTargets({
      state: {
        agentStatusByPaneKey: state.agentStatusByPaneKey,
        tabsByWorktree: state.tabsByWorktree,
        unifiedTabsByWorktree: state.unifiedTabsByWorktree,
        terminalLayoutsByTabId: state.terminalLayoutsByTabId,
        ptyIdsByTabId: state.ptyIdsByTabId,
        runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
        sendApprovalGuardEnvironmentIds: guardIds
      },
      siblingWorktrees,
      chatNames
    })
    const next: SiblingTargetRow[] = derived.map((target) => {
      const entry = state.agentStatusByPaneKey.get(target.paneKey)
      const dotState: SiblingTargetRow['dotState'] =
        entry?.state === 'blocked'
          ? 'permission'
          : entry?.state === 'working'
            ? 'working'
            : entry?.state === 'waiting'
              ? 'waiting'
              : 'idle'
      return { target, dotState }
    })
    if (
      next.length !== previous.length ||
      next.some(
        (row, idx) =>
          row.dotState !== previous[idx]?.dotState || !shallow(row.target, previous[idx]?.target)
      )
    ) {
      previous = next
    }
    return previous
  }
}
