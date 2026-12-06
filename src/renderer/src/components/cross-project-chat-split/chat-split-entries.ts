import type { AppState } from '@/store/types'
import { structuredAgentSessionOwnerInputs } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { ShownNativeChatSurfaceEntry } from '../native-chat/pane/routing/native-chat-surface-slots'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { resolveChatSplitTab, type ChatSplitSnapshot } from './chat-split-reference'
import { chatSplitAnchorId } from './chat-split-state'

export function createChatSplitEntriesSelector(): (
  state: AppState,
  split: ChatSplitSnapshot,
  handoffs: readonly ShownNativeChatSurfaceEntry[]
) => readonly ShownNativeChatSurfaceEntry[] {
  let inputs: unknown[] = []
  let entries: readonly ShownNativeChatSurfaceEntry[] = []
  return (state, split, handoffs) => {
    const nextInputs: unknown[] = [
      handoffs,
      split.panes,
      split.focusedPane,
      split.maximizedPane,
      state.structuredChatSleptAtByPaneKey,
      ...structuredAgentSessionOwnerInputs(state)
    ]
    for (const { reference } of split.panes) {
      nextInputs.push(
        reference && state.unifiedTabsByWorktree[reference.worktreeId],
        reference && state.groupsByWorktree[reference.worktreeId]
      )
    }
    if (
      nextInputs.length === inputs.length &&
      nextInputs.every((input, index) => input === inputs[index])
    ) {
      return entries
    }
    inputs = nextInputs
    const next: ShownNativeChatSurfaceEntry[] = []
    for (const { id, reference } of split.panes) {
      const tab = reference && resolveChatSplitTab(state, reference)
      if (
        !tab ||
        !reference ||
        !isStructuredTab(tab) ||
        !tab.agentSessionAgent ||
        typeof state.structuredChatSleptAtByPaneKey[chatPaneKey(tab.entityId)] === 'number'
      ) {
        continue
      }
      const handoff = handoffs.find(
        (entry) => entry.tab.id === tab.id && entry.owner === reference.executionHostId
      )
      next.push({
        worktreeId: reference.worktreeId,
        tab,
        groupId: tab.groupId,
        surfaceGroupId: chatSplitAnchorId(id),
        splitPaneId: id,
        owner: reference.executionHostId,
        isActive: !split.maximizedPane || id === split.maximizedPane,
        isFocusedGroup:
          id === split.focusedPane && (!split.maximizedPane || id === split.maximizedPane),
        preparingHandoff: Boolean(handoff),
        retainEffectsWhileHidden: Boolean(split.maximizedPane),
        hasSplitGroups: true,
        handoffId: handoff?.handoffId ?? null
      })
    }
    for (const handoff of handoffs) {
      if (!next.some((entry) => entry.tab.id === handoff.tab.id && entry.owner === handoff.owner)) {
        next.push(handoff)
      }
    }
    entries = next
    return entries
  }
}
