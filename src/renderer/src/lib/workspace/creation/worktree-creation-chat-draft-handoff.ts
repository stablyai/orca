import { useAppStore } from '@/store/index'
import { moveStructuredAgentLaunchDraft } from '@/lib/agent-session/launch/structured-agent-session-launch-draft'
import { getStructuredAgentSessionLaunchOwner } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { requestBackgroundTerminalWorktreeMount } from '@/components/terminal/workspace-mounting/background-terminal-worktree-mount'
import {
  nativeChatComposerSelection,
  waitForNativeChatComposerHandoff
} from '@/components/native-chat/composer/focus/native-chat-composer-mount'
import { captureNativeChatComposerFocusIntent } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'

import * as scopes from '@/components/native-chat/drafts/native-chat-draft-scope'
import * as recovery from '@/components/native-chat/drafts/native-chat-launch-draft-recovery'
import * as writes from '@/components/native-chat/drafts/native-chat-composer-draft-persistence'
import { hasLocalChange } from '@/components/native-chat/drafts/native-chat-composer-draft-memory'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export function prepareWorktreeCreationLaunchDraft(
  source: string,
  workspaceId: string,
  { sessionId, executionHostId }: { sessionId: string; executionHostId: ExecutionHostId }
): void {
  const destination = scopes.structuredAgentSessionDraftScopeKey(sessionId)
  recovery.preparePendingLaunchDraftMove(source, destination, { workspaceId, executionHostId })
}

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
  const executionHostId = tab.executionHostId ?? getStructuredAgentSessionLaunchOwner(tab.entityId)
  if (!executionHostId || args.abandonedSignal.aborted) {
    return
  }
  prepareWorktreeCreationLaunchDraft(args.sourceScope, args.worktreeId, {
    sessionId: tab.entityId,
    executionHostId
  })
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
  if (hasLocalChange(args.sourceScope)) {
    await writes.nativeChatComposerDraftWriteSettled(args.sourceScope)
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
