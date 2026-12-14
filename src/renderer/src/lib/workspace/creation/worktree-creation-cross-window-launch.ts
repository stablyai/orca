import {
  detachNativeChatStagedFiles,
  getNativeChatStagedFilePaths
} from '@/components/native-chat/drafts/native-chat-draft-attachment-staging'
import { stagedInputPaths } from '@/components/native-chat/drafts/native-chat-staged-upload-queue'
import {
  pendingCreationChatDraftScopeKey,
  pendingCreationHeldChatMessage,
  pendingCreationOpensNativeChat,
  withPendingChatInput,
  type PendingQueuedChatMessage,
  type WorktreeCreationRequest
} from '@/lib/workspace/creation/pending-worktree-creation'
import { snapshotCrossWindowComposerDraft } from '@/lib/workspace/creation/worktree-creation-cross-window-input-sync'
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

function serializeQueuedMessages(messages: readonly PendingQueuedChatMessage[] | undefined) {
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
  const initialDraft = usesPendingNativeChat
    ? snapshotCrossWindowComposerDraft(sourceScope)
    : undefined
  const sentHeld = Boolean(
    usesPendingNativeChat &&
    pending &&
    pendingCreationHeldChatMessage({ ...pending, request }) !== null
  )
  const heldStagedPaths =
    structuredLaunch && sentHeld
      ? stagedInputPaths(new Set(getNativeChatStagedFilePaths(sourceScope)), {
          text: effectiveRequest.quickPrompt,
          attachments: pending?.heldChatAttachments
        })
      : []
  const hasPendingChatInput = Boolean(
    usesPendingNativeChat &&
    (initialDraft ||
      pending?.queuedChatMessages?.length ||
      pending?.heldChatAttachments?.length ||
      pending?.heldChatSkills?.length ||
      getNativeChatStagedFilePaths(sourceScope).length > 0)
  )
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
      ...(pending?.queuedChatMessages?.map((message) => message.text) ?? []),
      initialDraft?.text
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
      ...(hasPendingChatInput ? { hasPendingChatInput: true } : {}),
      ...(heldStagedPaths.length > 0 ? { stagedAttachmentPaths: heldStagedPaths } : {}),
      ...(effectiveRequest.ephemeralVmRecipe ? { ephemeralVmRecipe: true } : {}),
      ...(isPairedHost ? { isPairedHost: true } : {})
    }
  })
  if (!dispatched.ok) {
    return
  }
  if (!usesPendingNativeChat) {
    if (heldStagedPaths.length > 0) {
      detachNativeChatStagedFiles(sourceScope)
    }
    return
  }

  // In one synchronous turn: take the single authoritative draft/queue snapshot and retire the pending pane.
  const latestPending = useAppStore.getState().pendingWorktreeCreations[creationId]
  if (!latestPending) {
    return
  }
  const finalDraft = snapshotCrossWindowComposerDraft(sourceScope)
  const finalMessages: PendingQueuedChatMessage[] = []
  if (!sentHeld) {
    const lateHeld = pendingCreationHeldChatMessage({ ...latestPending, request })
    if (lateHeld !== null) {
      finalMessages.push({
        id: 'held',
        text: lateHeld,
        ...(latestPending.heldChatAttachments?.length
          ? { attachments: latestPending.heldChatAttachments }
          : {}),
        ...(latestPending.heldChatSkills?.length ? { skills: latestPending.heldChatSkills } : {})
      })
    }
  }
  for (const message of latestPending.queuedChatMessages ?? []) {
    finalMessages.push(message)
  }
  const serializedFinalMessages = serializeQueuedMessages(finalMessages)
  const sourceStagedPaths = new Set(getNativeChatStagedFilePaths(sourceScope))
  const finalStagedPathsSet = new Set<string>()
  if (finalDraft) {
    for (const path of stagedInputPaths(sourceStagedPaths, {
      text: finalDraft.text,
      attachments: finalDraft.images
    })) {
      finalStagedPathsSet.add(path)
    }
    for (const path of Object.values(finalDraft.pastedTextFiles ?? {})) {
      if (sourceStagedPaths.has(path)) {
        finalStagedPathsSet.add(path)
      }
    }
  }
  for (const message of finalMessages) {
    for (const path of stagedInputPaths(sourceStagedPaths, {
      text: message.text,
      attachments: message.attachments
    })) {
      finalStagedPathsSet.add(path)
    }
  }
  const finalStagedPaths = [...finalStagedPathsSet]
  if (finalStagedPaths.length > 0 || heldStagedPaths.length > 0) {
    // Owner window now holds staging and release of these files; don't unlink them when pending clears here.
    detachNativeChatStagedFiles(sourceScope)
  }
  useAppStore.getState().removePendingWorktreeCreation(creationId, { cleanupVm: false })

  if (!finalDraft && !serializedFinalMessages && finalStagedPaths.length === 0) {
    return
  }
  const finalRecoverablePrompt =
    [...finalMessages.map((message) => message.text), finalDraft?.text]
      .map((part) => part?.trim())
      .filter((part): part is string => Boolean(part))
      .join('\n\n') || undefined
  await dispatchCreatedWorkspaceAgentLaunch({
    requestId: `${creationId}:handoff-input`,
    target,
    recoverablePrompt: finalRecoverablePrompt,
    payload: {
      kind: 'worktree-creation-input-sync',
      creationId,
      repoId: effectiveRequest.repoId,
      ...(finalDraft ? { composerDraft: finalDraft } : {}),
      ...(serializedFinalMessages ? { newMessages: serializedFinalMessages } : {}),
      ...(finalStagedPaths.length > 0 ? { stagedAttachmentPaths: finalStagedPaths } : {})
    }
  })
}
