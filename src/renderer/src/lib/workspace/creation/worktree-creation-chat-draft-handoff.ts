import { useAppStore } from '@/store/index'
import { moveStructuredAgentLaunchDraft } from '@/lib/agent-session/launch/structured-agent-session-launch-draft'
import { getStructuredAgentSessionLaunchOwner } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { requestBackgroundTerminalWorktreeMount } from '@/components/terminal/workspace-mounting/background-terminal-worktree-mount'
import {
  nativeChatComposerSelection,
  waitForNativeChatComposerHandoff
} from '@/components/native-chat/composer/focus/native-chat-composer-mount'
import { captureNativeChatComposerFocusIntent } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'

const HANDOFF_READY_TIMEOUT_MS = 5000

/** Transfer composer draft and selection from a pending worktree creation into its opened chat tab. */
export async function handOffWorktreeCreationChatDraft(args: {
  readonly creationId: string
  readonly worktreeId: string
  readonly sourceScope: string
  readonly tabId: string | null
  readonly shouldActivateOnCompletion: boolean
  readonly abandonedSignal: AbortSignal
  readonly revealAbandonedSignal: AbortSignal
}): Promise<void> {
  const tab = args.tabId ? useAppStore.getState().getTab(args.tabId) : null
  if (tab?.contentType !== 'agent-session') {
    return
  }
  const state = useAppStore.getState()
  if (
    args.shouldActivateOnCompletion &&
    state.activeView === 'terminal' &&
    state.activePendingCreationId === args.creationId
  ) {
    requestBackgroundTerminalWorktreeMount({ worktreeId: args.worktreeId, tabIds: [tab.id] })
    await waitForNativeChatComposerHandoff(
      args.sourceScope,
      tab.id,
      args.revealAbandonedSignal,
      HANDOFF_READY_TIMEOUT_MS
    )
  }
  if (args.abandonedSignal.aborted) {
    return
  }
  const selection = args.revealAbandonedSignal.aborted
    ? undefined
    : nativeChatComposerSelection(args.sourceScope)
  if (selection) {
    captureNativeChatComposerFocusIntent().request(tab.id)
  }
  const executionHostId = tab.executionHostId ?? getStructuredAgentSessionLaunchOwner(tab.entityId)
  if (
    !executionHostId ||
    !(await moveStructuredAgentLaunchDraft(
      { sessionId: tab.entityId, worktreeId: args.worktreeId, executionHostId },
      args.sourceScope,
      selection
    ))
  ) {
    throw new Error('draft_handoff_blocked')
  }
}
