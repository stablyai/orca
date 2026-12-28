import { isPendingCreationInFront } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store/index'
import { moveStructuredAgentLaunchDraft } from '@/lib/agent-session/launch/structured-agent-session-launch-draft'
import { getStructuredAgentSessionLaunchOwner } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { requestBackgroundTerminalWorktreeMount } from '@/store/terminals/mounting/background-terminal-worktree-mount'
import {
  nativeChatComposerSelection,
  waitForNativeChatComposerHandoff
} from '@/store/native-chat/mounted-composers/native-chat-composer-mount'
import { captureNativeChatComposerFocusIntent } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { draftHost } from './native-chat-draft-owner'
import * as scopes from '@/store/native-chat/drafts/native-chat-draft-scope'
import * as recovery from '@/store/native-chat/drafts/native-chat-launch-draft-recovery'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { nativeChatComposerDraftWriteSettled } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'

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
  const executionHostId = tab.executionHostId
    ? draftHost(useAppStore.getState(), args.worktreeId, tab.executionHostId)
    : getStructuredAgentSessionLaunchOwner(tab.entityId)
  if (!executionHostId || args.abandonedSignal.aborted) {
    return
  }
  recovery.preparePendingLaunchDraftMove(
    args.sourceScope,
    scopes.structuredAgentSessionDraftScopeKey(tab.entityId),
    {
      workspaceId: args.worktreeId,
      executionHostId
    }
  )
  const state = useAppStore.getState()
  const reveal =
    args.shouldActivateOnCompletion &&
    state.activeView === 'terminal' &&
    isPendingCreationInFront(state, args.creationId)
  if (reveal) {
    requestBackgroundTerminalWorktreeMount({ worktreeId: args.worktreeId, tabIds: [tab.id] })
  }
  const deadline = performance.now() + HANDOFF_READY_TIMEOUT_MS
  await withTimeout(
    nativeChatComposerDraftWriteSettled(args.sourceScope),
    HANDOFF_READY_TIMEOUT_MS,
    false
  )
  if (reveal) {
    await waitForNativeChatComposerHandoff(
      args.sourceScope,
      tab.id,
      args.revealAbandonedSignal,
      Math.max(0, deadline - performance.now())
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
  moveStructuredAgentLaunchDraft(
    { sessionId: tab.entityId, worktreeId: args.worktreeId, executionHostId },
    args.sourceScope,
    selection
  )
}
