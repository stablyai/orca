import { useAppStore } from '@/store/index'
import { getStructuredAgentSessionLaunchOwner } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import {
  reconcileNativeChatStagedDraft,
  stageNativeChatDraftFile
} from '@/components/native-chat/drafts/native-chat-draft-attachment-staging'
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
  OwnershipWorktreeCreationInputSyncPayload,
  OwnershipWorktreeCreationLaunchPayload
} from '../../../../../shared/window-ownership/window-ownership-contracts'

export type WorktreeCreationCrossWindowHandoff = {
  readonly hasPendingChatInput?: boolean
  readonly heldChatAttachments?: OwnershipWorktreeCreationLaunchPayload['heldChatAttachments']
  readonly heldChatSkills?: OwnershipWorktreeCreationLaunchPayload['heldChatSkills']
  readonly stagedAttachmentPaths?: readonly string[]
}

/** Owner-private staging scope for the opening turn; never touches the creator's persisted pending draft scope. */
export function crossWindowHandoffStagingScopeKey(creationId: string): string {
  return `cross-window-handoff:${creationId}`
}

export function snapshotCrossWindowComposerDraft(
  sourceScope: string
): OwnershipWorktreeCreationComposerDraft | undefined {
  const raw = readNativeChatComposerDraft(sourceScope)
  const hasPasted = Boolean(raw.pastedTextFiles && Object.keys(raw.pastedTextFiles).length > 0)
  if (raw.text === '' && raw.images.length === 0 && !hasPasted) {
    return undefined
  }
  return {
    text: raw.text,
    ...(hasPasted ? { pastedTextFiles: { ...raw.pastedTextFiles } } : {}),
    ...(raw.images.length > 0
      ? {
          images: raw.images.map(({ id, path, connectionId, unavailableName }) => ({
            id,
            path,
            ...(connectionId ? { connectionId } : {}),
            ...(unavailableName !== undefined ? { unavailableName } : {})
          }))
        }
      : {})
  }
}

type CrossWindowHandoffSession = {
  readonly tabId: string
  readonly sessionId: string
  readonly owner?: NativeChatComposerDraftOwner
  readonly agent: TuiAgent
  readonly acceptedMessageIds: Set<string>
  draftApplied: boolean
  deliveryChain: Promise<boolean>
}

const MAX_CROSS_WINDOW_HANDOFF_SESSIONS = 64
const crossWindowHandoffSessions = new Map<string, CrossWindowHandoffSession>()

export function resolveStructuredSessionHandoffSource(
  creationId: string,
  agent: TuiAgent,
  handoff: WorktreeCreationCrossWindowHandoff | undefined,
  pending: PendingWorktreeCreation | undefined
) {
  if (!handoff) {
    return { sourceScope: pendingCreationChatDraftScopeKey(creationId), queuedSource: pending }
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

/** Remember an opened cross-window chat so the creator's single final draft/queue snapshot lands behind the opening turn. */
export function registerCrossWindowWorktreeChatHandoffSession(
  creationId: string,
  tabId: string | null,
  agent: TuiAgent,
  handoff: WorktreeCreationCrossWindowHandoff | undefined,
  hasHeldPrompt: boolean,
  deliveryChain: Promise<boolean>
): void {
  if (!handoff || tabId === null) {
    return
  }
  const tab = useAppStore.getState().getTab(tabId)
  if (tab?.contentType !== 'agent-session') {
    return
  }
  const executionHostId = tab.executionHostId ?? getStructuredAgentSessionLaunchOwner(tab.entityId)
  const acceptedMessageIds = new Set<string>()
  if (hasHeldPrompt) {
    acceptedMessageIds.add('held')
  }
  crossWindowHandoffSessions.delete(creationId)
  crossWindowHandoffSessions.set(creationId, {
    tabId: tab.id,
    sessionId: tab.entityId,
    ...(executionHostId ? { owner: { workspaceId: tab.worktreeId, executionHostId } } : {}),
    agent,
    acceptedMessageIds,
    draftApplied: false,
    deliveryChain
  })
  while (crossWindowHandoffSessions.size > MAX_CROSS_WINDOW_HANDOFF_SESSIONS) {
    const oldest = crossWindowHandoffSessions.keys().next().value
    if (oldest === undefined) {
      break
    }
    crossWindowHandoffSessions.delete(oldest)
  }
}

/** Apply the creator's single authoritative draft and queue snapshot directly to the owner session. */
export function applyCrossWindowWorktreeChatInputSync(
  payload: OwnershipWorktreeCreationInputSyncPayload
): { readonly ok: boolean } {
  const session = crossWindowHandoffSessions.get(payload.creationId)
  if (!session) {
    return { ok: false }
  }
  const destScope = structuredAgentSessionDraftScopeKey(session.sessionId)
  const unseenMessages = (payload.newMessages ?? []).filter((message) => {
    if (session.acceptedMessageIds.has(message.id)) {
      return false
    }
    session.acceptedMessageIds.add(message.id)
    return true
  })
  // Register transferred paths and acquire queued-message leases before any draft reconciliation.
  for (const stagedPath of payload.stagedAttachmentPaths ?? []) {
    stageNativeChatDraftFile(destScope, stagedPath)
  }
  const syncedQueued =
    unseenMessages.length > 0
      ? capturePendingCreationQueuedChatMessages(destScope, {
          queuedChatMessages: unseenMessages,
          request: { agent: session.agent }
        })
      : null
  if (payload.composerDraft && !session.draftApplied) {
    session.draftApplied = true
    const existing = snapshotCrossWindowComposerDraft(destScope)
    if (!existing) {
      updateNativeChatComposerDraft(
        destScope,
        {
          text: payload.composerDraft.text,
          document: undefined,
          images: payload.composerDraft.images ?? [],
          pastedTextFiles: payload.composerDraft.pastedTextFiles ?? {},
          ...(session.owner ? { owner: session.owner } : {})
        },
        'immediate'
      )
    } else {
      appendToNativeChatComposerDraft(
        destScope,
        {
          text: payload.composerDraft.text,
          images: payload.composerDraft.images ?? [],
          ...(payload.composerDraft.pastedTextFiles
            ? { pastedTextFiles: payload.composerDraft.pastedTextFiles }
            : {})
        },
        session.owner
      )
    }
  }
  if (payload.stagedAttachmentPaths?.length) {
    reconcileNativeChatStagedDraft(destScope, readNativeChatComposerDraft(destScope))
  }
  if (syncedQueued) {
    const priorChain = session.deliveryChain
    session.deliveryChain = syncedQueued.deliverToTab(
      session.tabId,
      priorChain.then((delivered) => ({ delivered }))
    )
  }
  return { ok: true }
}

export function clearCrossWindowWorktreeChatHandoffSessionsForTests(): void {
  crossWindowHandoffSessions.clear()
}
