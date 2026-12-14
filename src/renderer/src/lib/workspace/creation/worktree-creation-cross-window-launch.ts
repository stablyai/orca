import {
  detachNativeChatStagedFiles,
  getNativeChatStagedFilePaths
} from '@/components/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  pendingCreationChatDraftScopeKey,
  pendingCreationHeldChatMessage,
  pendingCreationOpensNativeChat,
  withPendingChatInput,
  type PendingQueuedChatMessage,
  type WorktreeCreationRequest
} from '@/lib/workspace/creation/pending-worktree-creation'
import {
  sameCrossWindowComposerDraft,
  snapshotCrossWindowComposerDraft
} from '@/lib/workspace/creation/worktree-creation-cross-window-input-sync'
import type { WorktreeStartupPayload } from '@/lib/workspace/creation/worktree-startup-payload'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  dispatchCreatedWorkspaceAgentLaunch,
  type CreatedWorkspaceOtherOwner
} from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import { useAppStore } from '@/store/index'
import type { CreatedWorktreeResult } from '@/store/slices/worktrees/create/worktree-create-payload'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { WorktreeDefaultTabsLaunch } from '../../../../../shared/worktree/creation/launch-types'

const MAX_CROSS_WINDOW_INPUT_SYNC_PASSES = 3

function serializeQueuedMessages(messages: readonly PendingQueuedChatMessage[] | undefined):
  | readonly {
      readonly id: string
      readonly text: string
      readonly attachments?: readonly {
        readonly id: string
        readonly path: string
        readonly connectionId?: string
        readonly unavailableName?: string
      }[]
      readonly skills?: PendingQueuedChatMessage['skills']
    }[]
  | undefined {
  if (!messages?.length) {
    return undefined
  }
  return messages.map(({ id, text, attachments, skills }) => ({
    id,
    text,
    ...(attachments?.length
      ? {
          attachments: attachments.map(({ id: attId, path, connectionId, unavailableName }) => ({
            id: attId,
            path,
            ...(connectionId ? { connectionId } : {}),
            ...(unavailableName !== undefined ? { unavailableName } : {})
          }))
        }
      : {}),
    ...(skills?.length ? { skills } : {})
  }))
}

export async function dispatchWorktreeCreationInOwnerWindow(args: {
  readonly creationId: string
  readonly request: WorktreeCreationRequest
  readonly result: CreatedWorktreeResult
  readonly target: CreatedWorkspaceOtherOwner
  readonly startupOpt?: WorktreeStartupPayload
  readonly defaultTabs?: WorktreeDefaultTabsLaunch
  readonly structuredLaunch: boolean
  readonly creationHostId?: ExecutionHostId
}): Promise<void> {
  const {
    creationId,
    request,
    result,
    target,
    startupOpt,
    defaultTabs,
    structuredLaunch,
    creationHostId
  } = args
  const { agent, agentLaunchRoute } = request
  const hasExplicitTerminalWork = Boolean(
    startupOpt || result.setup || request.issueCommand || defaultTabs
  )
  if (
    !(
      (structuredLaunch && agent !== null) ||
      (!structuredLaunch && (agent !== null || hasExplicitTerminalWork))
    )
  ) {
    return
  }

  const state = useAppStore.getState()
  const pending = state.pendingWorktreeCreations[creationId]
  const effectiveRequest = structuredLaunch
    ? withPendingChatInput(pending, {
        ...request,
        ...(pending?.request.launchInputs
          ? { launchInputs: { ...request.launchInputs, ...pending.request.launchInputs } }
          : {})
      })
    : request
  const usesPendingNativeChat = Boolean(
    structuredLaunch && pending && pendingCreationOpensNativeChat({ phase: pending.phase, request })
  )
  const sourceScope = pendingCreationChatDraftScopeKey(creationId)
  const composerDraft = usesPendingNativeChat
    ? snapshotCrossWindowComposerDraft(sourceScope)
    : undefined
  const queuedChatMessages = usesPendingNativeChat
    ? serializeQueuedMessages(pending?.queuedChatMessages)
    : undefined
  const stagedAttachmentPaths = structuredLaunch ? getNativeChatStagedFilePaths(sourceScope) : []
  let sentHeld = Boolean(
    usesPendingNativeChat &&
    pending &&
    pendingCreationHeldChatMessage({ ...pending, request }) !== null
  )
  const sentQueuedIds = new Set((queuedChatMessages ?? []).map((message) => message.id))
  const sentStagedPaths = new Set(stagedAttachmentPaths)
  let lastSentDraft = composerDraft
  const resolvedStartupPlan =
    effectiveRequest.startupPlan ?? effectiveRequest.creationStartup?.legacy().startupPlan ?? null
  const launchToken = startupOpt?.launchToken ?? resolvedStartupPlan?.launchToken
  const isPairedHost =
    parseExecutionHostId(creationHostId)?.kind === 'runtime' ||
    Boolean(runtimeEnvironmentIdOrLocalUnlessTwin(state, result.worktree.id))
  const launchDraftPrompt = effectiveRequest.launchDraftPrompt
  const recoverablePrompt =
    [
      launchDraftPrompt ?? effectiveRequest.quickPrompt,
      ...(queuedChatMessages?.map((message) => message.text) ?? []),
      composerDraft?.text
    ]
      .map((part) => part?.trim())
      .filter((part): part is string => Boolean(part))
      .join('\n\n') || undefined

  const dispatched = await dispatchCreatedWorkspaceAgentLaunch({
    requestId: creationId,
    target,
    recoverablePrompt,
    payload: {
      kind: 'worktree-creation',
      creationId,
      repoId: effectiveRequest.repoId,
      agent,
      ...(agentLaunchRoute ? { agentLaunchRoute } : {}),
      structuredLaunch,
      ...(result.setup ? { setup: result.setup } : {}),
      ...(effectiveRequest.issueCommand ? { issueCommand: effectiveRequest.issueCommand } : {}),
      ...(defaultTabs ? { defaultTabs } : {}),
      ...(effectiveRequest.setupOnly ? { setupOnly: true } : {}),
      ...(resolvedStartupPlan ? { startupPlan: resolvedStartupPlan } : {}),
      ...(launchToken ? { launchToken } : {}),
      quickPrompt: effectiveRequest.quickPrompt,
      ...(launchDraftPrompt ? { launchDraftPrompt } : {}),
      ...(effectiveRequest.promptDelivery
        ? { promptDelivery: effectiveRequest.promptDelivery }
        : {}),
      ...(effectiveRequest.quickTelemetry
        ? { quickTelemetry: effectiveRequest.quickTelemetry }
        : {}),
      ...(effectiveRequest.launchInputs ? { launchInputs: effectiveRequest.launchInputs } : {}),
      ...(pending?.heldChatAttachments?.length
        ? {
            heldChatAttachments: pending.heldChatAttachments.map(({ id, path, connectionId }) => ({
              id,
              path,
              ...(connectionId ? { connectionId } : {})
            }))
          }
        : {}),
      ...(pending?.heldChatSkills?.length ? { heldChatSkills: pending.heldChatSkills } : {}),
      ...(queuedChatMessages ? { queuedChatMessages } : {}),
      ...(composerDraft ? { composerDraft } : {}),
      ...(stagedAttachmentPaths.length > 0 ? { stagedAttachmentPaths } : {}),
      ...(effectiveRequest.ephemeralVmRecipe ? { ephemeralVmRecipe: true } : {}),
      ...(isPairedHost ? { isPairedHost: true } : {})
    }
  })
  if (dispatched.ok && usesPendingNativeChat) {
    // Hand over any draft edits or queued follow-ups typed while awaiting the owner window.
    for (let pass = 0; pass < MAX_CROSS_WINDOW_INPUT_SYNC_PASSES; pass += 1) {
      const latestPending = useAppStore.getState().pendingWorktreeCreations[creationId]
      if (!latestPending) {
        break
      }
      const latestDraft = snapshotCrossWindowComposerDraft(sourceScope)
      const composerDraftChanged = !sameCrossWindowComposerDraft(latestDraft, lastSentDraft)
      const newMessages: PendingQueuedChatMessage[] = []
      let includesLateHeld = false
      if (!sentHeld) {
        const lateHeld = pendingCreationHeldChatMessage({ ...latestPending, request })
        if (lateHeld !== null) {
          includesLateHeld = true
          newMessages.push({
            id: 'held',
            text: lateHeld,
            ...(latestPending.heldChatAttachments?.length
              ? { attachments: latestPending.heldChatAttachments }
              : {}),
            ...(latestPending.heldChatSkills?.length
              ? { skills: latestPending.heldChatSkills }
              : {})
          })
        }
      }
      for (const message of latestPending.queuedChatMessages ?? []) {
        if (!sentQueuedIds.has(message.id)) {
          newMessages.push(message)
        }
      }
      const serializedNewMessages = serializeQueuedMessages(newMessages)
      const newStagedPaths = getNativeChatStagedFilePaths(sourceScope).filter(
        (stagedPath) => !sentStagedPaths.has(stagedPath)
      )
      if (!composerDraftChanged && !serializedNewMessages && newStagedPaths.length === 0) {
        break
      }
      const synced = await dispatchCreatedWorkspaceAgentLaunch({
        requestId: `${creationId}:sync:${pass + 1}`,
        target,
        payload: {
          kind: 'worktree-creation-input-sync',
          creationId,
          repoId: effectiveRequest.repoId,
          composerDraftChanged,
          ...(latestDraft ? { composerDraft: latestDraft } : {}),
          ...(serializedNewMessages ? { newMessages: serializedNewMessages } : {}),
          ...(newStagedPaths.length > 0 ? { stagedAttachmentPaths: newStagedPaths } : {})
        }
      })
      if (!synced.ok) {
        break
      }
      lastSentDraft = latestDraft
      if (includesLateHeld) {
        sentHeld = true
      }
      for (const message of newMessages) {
        if (message.id !== 'held') {
          sentQueuedIds.add(message.id)
        }
      }
      for (const stagedPath of newStagedPaths) {
        sentStagedPaths.add(stagedPath)
      }
    }
  }
  if (dispatched.ok && sentStagedPaths.size > 0) {
    // Owner window now holds staging and release of these files; don't unlink them when pending clears here.
    detachNativeChatStagedFiles(sourceScope)
  }
}
