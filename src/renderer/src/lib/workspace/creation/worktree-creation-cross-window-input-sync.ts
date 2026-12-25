import { applyCrossWindowComposerDraft } from '@/components/native-chat/drafts/native-chat-cross-window-draft'
import type { ChatAttachmentSpan } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { useAppStore } from '@/store/index'
import { getStructuredAgentSessionLaunchOwner } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { stageNativeChatDraftFile } from '@/components/native-chat/drafts/native-chat-draft-attachment-staging'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import type { NativeChatComposerDraftOwner } from '@/components/native-chat/drafts/native-chat-composer-draft-storage'
import {
  pendingCreationChatDraftScopeKey,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'
import { capturePendingCreationQueuedChatMessages } from '@/lib/workspace/creation/worktree-creation-queued-chat-messages'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  OwnershipWorktreeCreationComposerDraft,
  OwnershipWorktreeCreationLaunchPayload,
  OwnershipWorktreeCreationQueuedChatMessage
} from '../../../../../shared/window-ownership/window-ownership-contracts'

export type WorktreeCreationCrossWindowHandoff = {
  readonly hasPendingChatInput?: boolean
  readonly heldChatAttachments?: OwnershipWorktreeCreationLaunchPayload['heldChatAttachments']
  readonly heldChatAudio?: readonly ChatAttachmentSpan[]
  readonly heldChatSkills?: OwnershipWorktreeCreationLaunchPayload['heldChatSkills']
  readonly stagedAttachmentPaths?: readonly string[]
  readonly composerDraft?: OwnershipWorktreeCreationComposerDraft
  readonly queuedChatMessages?: readonly OwnershipWorktreeCreationQueuedChatMessage[]
  readonly inputStagedAttachmentPaths?: readonly string[]
}

/** Owner-private staging scope for the opening turn; never touches the creator's persisted pending draft scope. */
export function crossWindowHandoffStagingScopeKey(creationId: string): string {
  return `cross-window-handoff:${creationId}`
}

export function resolveStructuredSessionHandoffSource(
  creationId: string,
  agent: TuiAgent,
  handoff: WorktreeCreationCrossWindowHandoff | undefined,
  pending: PendingWorktreeCreation | undefined
) {
  if (!handoff) {
    return {
      sourceScope: pendingCreationChatDraftScopeKey(creationId),
      queuedSource: pending ? { ...pending, request: { ...pending.request, agent } } : undefined
    }
  }
  const sourceScope = crossWindowHandoffStagingScopeKey(creationId)
  for (const stagedPath of handoff.stagedAttachmentPaths ?? []) {
    stageNativeChatDraftFile(sourceScope, stagedPath, false)
  }
  return {
    sourceScope,
    queuedSource: {
      heldChatAttachments: handoff.heldChatAttachments?.map((attachment, index) => ({
        id: attachment.id ?? `held-${index}`,
        path: attachment.path,
        ...(attachment.connectionId ? { connectionId: attachment.connectionId } : {})
      })),
      request: { agent }
    }
  }
}

/** Apply the creator's single final draft and queued follow-ups directly to the opened owner chat tab. */
export function applyCrossWindowWorktreeChatHandoffInput(
  tabId: string | null,
  agent: TuiAgent,
  handoff: WorktreeCreationCrossWindowHandoff | undefined,
  firstMessage: Promise<{ delivered: boolean }> | undefined
): void {
  if (!handoff || tabId === null) {
    return
  }
  const { composerDraft, queuedChatMessages, inputStagedAttachmentPaths } = handoff
  if (!composerDraft && !queuedChatMessages?.length && !inputStagedAttachmentPaths?.length) {
    return
  }
  const tab = useAppStore.getState().getTab(tabId)
  if (tab?.contentType !== 'agent-session') {
    return
  }
  const sessionId = tab.entityId
  const destScope = structuredAgentSessionDraftScopeKey(sessionId)
  const executionHostId = tab.executionHostId ?? getStructuredAgentSessionLaunchOwner(sessionId)
  const owner: NativeChatComposerDraftOwner | undefined = executionHostId
    ? { workspaceId: tab.worktreeId, executionHostId }
    : undefined

  // Register transferred paths and acquire queued-message leases before any draft reconciliation.
  for (const stagedPath of inputStagedAttachmentPaths ?? []) {
    stageNativeChatDraftFile(destScope, stagedPath)
  }
  const syncedQueued = queuedChatMessages?.length
    ? capturePendingCreationQueuedChatMessages(destScope, {
        queuedChatMessages,
        request: { agent }
      })
    : null
  applyCrossWindowComposerDraft(
    destScope,
    composerDraft,
    owner,
    Boolean(inputStagedAttachmentPaths?.length)
  )
  if (syncedQueued) {
    void syncedQueued.deliverToTab(tabId, firstMessage)
  }
}
