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
import { capturePendingCreationQueuedChatMessages } from '@/lib/workspace/creation/worktree-creation-queued-chat-messages'
import type { WorktreeCreationCrossWindowHandoff } from '@/lib/workspace/creation/worktree-creation-chat-draft-handoff'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  OwnershipWorktreeCreationComposerDraft,
  OwnershipWorktreeCreationInputSyncPayload
} from '../../../../../shared/window-ownership/window-ownership-contracts'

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

export function sameCrossWindowComposerDraft(
  left: OwnershipWorktreeCreationComposerDraft | undefined,
  right: OwnershipWorktreeCreationComposerDraft | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right || left.text !== right.text) {
    return false
  }
  const leftImages = left.images ?? []
  const rightImages = right.images ?? []
  if (
    leftImages.length !== rightImages.length ||
    leftImages.some(
      (img, index) =>
        img.id !== rightImages[index]?.id ||
        img.path !== rightImages[index]?.path ||
        img.connectionId !== rightImages[index]?.connectionId ||
        img.unavailableName !== rightImages[index]?.unavailableName
    )
  ) {
    return false
  }
  const leftPasted = left.pastedTextFiles ?? {}
  const rightPasted = right.pastedTextFiles ?? {}
  const leftKeys = Object.keys(leftPasted)
  return (
    leftKeys.length === Object.keys(rightPasted).length &&
    leftKeys.every((key) => leftPasted[key] === rightPasted[key])
  )
}

type CrossWindowHandoffSession = {
  readonly tabId: string
  readonly sessionId: string
  readonly owner?: NativeChatComposerDraftOwner
  readonly agent: TuiAgent
  lastSyncedDraft: OwnershipWorktreeCreationComposerDraft | undefined
  readonly acceptedMessageIds: Set<string>
  deliveryChain: Promise<boolean>
}

const MAX_CROSS_WINDOW_HANDOFF_SESSIONS = 64
const crossWindowHandoffSessions = new Map<string, CrossWindowHandoffSession>()

/** Remember an opened cross-window chat so edits or queued follow-ups typed during handoff can sync once. */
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
  const acceptedMessageIds = new Set(
    (handoff.queuedChatMessages ?? []).map((message) => message.id)
  )
  if (hasHeldPrompt) {
    acceptedMessageIds.add('held')
  }
  crossWindowHandoffSessions.delete(creationId)
  crossWindowHandoffSessions.set(creationId, {
    tabId: tab.id,
    sessionId: tab.entityId,
    ...(executionHostId ? { owner: { workspaceId: tab.worktreeId, executionHostId } } : {}),
    agent,
    lastSyncedDraft: handoff.composerDraft,
    acceptedMessageIds,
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

/** Apply late draft edits and newly queued follow-ups from the creator window without duplicating earlier sends. */
export function applyCrossWindowWorktreeChatInputSync(
  payload: OwnershipWorktreeCreationInputSyncPayload
): { readonly ok: boolean; readonly message?: string } {
  const session = crossWindowHandoffSessions.get(payload.creationId)
  if (!session) {
    return { ok: false }
  }
  const destScope = structuredAgentSessionDraftScopeKey(session.sessionId)
  if (payload.composerDraftChanged) {
    const currentDest = snapshotCrossWindowComposerDraft(destScope)
    const nextDraft = payload.composerDraft
    if (sameCrossWindowComposerDraft(currentDest, session.lastSyncedDraft)) {
      // Update or clear via updateNativeChatComposerDraft so active staged leases on destScope survive.
      updateNativeChatComposerDraft(
        destScope,
        {
          text: nextDraft?.text ?? '',
          document: undefined,
          images: nextDraft?.images ?? [],
          pastedTextFiles: nextDraft?.pastedTextFiles ?? {},
          ...(session.owner ? { owner: session.owner } : {})
        },
        'immediate'
      )
    } else if (nextDraft) {
      const priorText = session.lastSyncedDraft?.text ?? ''
      const addedText =
        priorText && nextDraft.text.startsWith(priorText)
          ? nextDraft.text.slice(priorText.length)
          : nextDraft.text
      const existingIds = new Set([
        ...(session.lastSyncedDraft?.images ?? []).map((img) => img.id),
        ...(currentDest?.images ?? []).map((img) => img.id)
      ])
      const addedImages = (nextDraft.images ?? []).filter((img) => !existingIds.has(img.id))
      if (addedText !== '' || addedImages.length > 0) {
        appendToNativeChatComposerDraft(
          destScope,
          {
            text: addedText,
            images: addedImages,
            ...(nextDraft.pastedTextFiles ? { pastedTextFiles: nextDraft.pastedTextFiles } : {})
          },
          session.owner
        )
      }
    }
    session.lastSyncedDraft = nextDraft
  }
  for (const stagedPath of payload.stagedAttachmentPaths ?? []) {
    stageNativeChatDraftFile(destScope, stagedPath)
  }
  const unseenMessages = (payload.newMessages ?? []).filter((message) => {
    if (session.acceptedMessageIds.has(message.id)) {
      return false
    }
    session.acceptedMessageIds.add(message.id)
    return true
  })
  if (unseenMessages.length > 0) {
    const syncedQueued = capturePendingCreationQueuedChatMessages(destScope, {
      queuedChatMessages: unseenMessages,
      request: { agent: session.agent }
    })
    reconcileNativeChatStagedDraft(destScope, readNativeChatComposerDraft(destScope))
    const priorChain = session.deliveryChain
    session.deliveryChain = syncedQueued.deliverToTab(
      session.tabId,
      priorChain.then((delivered) => ({ delivered }))
    )
  } else if (payload.stagedAttachmentPaths?.length) {
    reconcileNativeChatStagedDraft(destScope, readNativeChatComposerDraft(destScope))
  }
  return { ok: true }
}

export function clearCrossWindowWorktreeChatHandoffSessionsForTests(): void {
  crossWindowHandoffSessions.clear()
}
