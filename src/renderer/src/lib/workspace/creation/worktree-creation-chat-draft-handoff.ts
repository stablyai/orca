import { useAppStore } from '@/store/index'
import { moveStructuredAgentLaunchDraft } from '@/lib/agent-session/launch/structured-agent-session-launch-draft'
import { getStructuredAgentSessionLaunchOwner } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { requestBackgroundTerminalWorktreeMount } from '@/components/terminal/workspace-mounting/background-terminal-worktree-mount'
import {
  nativeChatComposerSelection,
  waitForNativeChatComposerHandoff
} from '@/components/native-chat/composer/focus/native-chat-composer-mount'
import { captureNativeChatComposerFocusIntent } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { updateNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { deleteNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-removal'
import {
  detachNativeChatStagedFiles,
  stageNativeChatDraftFile
} from '@/components/native-chat/drafts/native-chat-draft-attachment-staging'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  OwnershipWorktreeCreationComposerDraft,
  OwnershipWorktreeCreationLaunchPayload,
  OwnershipWorktreeCreationQueuedChatMessage
} from '../../../../../shared/window-ownership/window-ownership-contracts'

export type WorktreeCreationCrossWindowHandoff = {
  readonly heldChatAttachments?: OwnershipWorktreeCreationLaunchPayload['heldChatAttachments']
  readonly heldChatSkills?: OwnershipWorktreeCreationLaunchPayload['heldChatSkills']
  readonly queuedChatMessages?: readonly OwnershipWorktreeCreationQueuedChatMessage[]
  readonly composerDraft?: OwnershipWorktreeCreationComposerDraft
  readonly stagedAttachmentPaths?: readonly string[]
}

/** Seed cross-window draft and staged files onto `sourceScope`, returning the queued-message source. */
export function seedCrossWindowWorktreeChatHandoff(
  sourceScope: string,
  handoff: WorktreeCreationCrossWindowHandoff,
  agent: TuiAgent
) {
  for (const stagedPath of handoff.stagedAttachmentPaths ?? []) {
    stageNativeChatDraftFile(sourceScope, stagedPath)
  }
  if (handoff.composerDraft) {
    // Seed the exact composer draft on sourceScope so handOffDraft moves it once without submitting.
    updateNativeChatComposerDraft(
      sourceScope,
      {
        text: handoff.composerDraft.text,
        document: undefined,
        images: handoff.composerDraft.images ?? [],
        pastedTextFiles: handoff.composerDraft.pastedTextFiles ?? {}
      },
      'immediate'
    )
  } else {
    deleteNativeChatComposerDraft(sourceScope)
  }
  return {
    heldChatAttachments: handoff.heldChatAttachments?.map((attachment, index) => ({
      id: attachment.id ?? `held-${index}`,
      path: attachment.path,
      ...(attachment.connectionId ? { connectionId: attachment.connectionId } : {})
    })),
    queuedChatMessages: handoff.queuedChatMessages,
    request: { agent }
  }
}

/** Drop owner-side temporary draft and staging tracking without unlinking creator-owned files. */
export function cleanupCrossWindowWorktreeChatHandoff(sourceScope: string): void {
  deleteNativeChatComposerDraft(sourceScope)
  detachNativeChatStagedFiles(sourceScope)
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
  if (executionHostId) {
    moveStructuredAgentLaunchDraft(
      { sessionId: tab.entityId, worktreeId: args.worktreeId, executionHostId },
      args.sourceScope,
      selection
    )
  }
}
