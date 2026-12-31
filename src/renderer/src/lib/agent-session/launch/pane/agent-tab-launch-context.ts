import { useAppStore } from '../../../../store/index'
import {
  captureNativeChatComposerFocusIntent,
  type NativeChatComposerFocusIntent
} from '@/lib/text-input/focus/native-chat-composer-focus-intent'

/** Where a new-agent-tab shortcut was pressed: the pane it targets and the focus it may take. */
export type AgentTabLaunchContext = {
  groupId: string | undefined
  focusIntent: NativeChatComposerFocusIntent
}

export function captureAgentTabLaunchContext(
  worktreeId: string,
  targetGroupId?: string
): AgentTabLaunchContext {
  const state = useAppStore.getState()
  return {
    groupId:
      targetGroupId ??
      state.activeGroupIdByWorktree[worktreeId] ??
      state.groupsByWorktree[worktreeId]?.[0]?.id,
    focusIntent: captureNativeChatComposerFocusIntent()
  }
}
