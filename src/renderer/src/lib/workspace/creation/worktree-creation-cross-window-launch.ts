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
  type PendingWorktreeCreation,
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
import type { OwnershipWorktreeCreationComposerDraft } from '../../../../../shared/window-ownership/window-ownership-contracts'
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

function mergePendingStructuredRequest(
  pending: PendingWorktreeCreation | undefined,
  request: WorktreeCreationRequest
): WorktreeCreationRequest {
  const mergedChatSessionOptions =
    request.launchInputs?.chatSessionOptions || pending?.request.launchInputs?.chatSessionOptions
      ? {
          ...request.launchInputs?.chatSessionOptions,
          ...pending?.request.launchInputs?.chatSessionOptions
        }
      : undefined
  const mergedLaunchInputs = pending?.request.launchInputs
    ? {
        ...request.launchInputs,
        ...pending.request.launchInputs,
        ...(mergedChatSessionOptions ? { chatSessionOptions: mergedChatSessionOptions } : {})
      }
    : request.launchInputs
  return withPendingChatInput(pending, {
    ...request,
    ...(mergedLaunchInputs ? { launchInputs: mergedLaunchInputs } : {})
  })
}

function buildRecoverablePrompt(
  effectiveRequest: WorktreeCreationRequest,
  pending: PendingWorktreeCreation | undefined,
  draft: OwnershipWorktreeCreationComposerDraft | undefined
): string | undefined {
  return (
    [
      effectiveRequest.launchDraftPrompt ?? effectiveRequest.quickPrompt,
      ...(pending?.queuedChatMessages?.map((message) => message.text) ?? []),
      draft?.text
    ]
      .map((part) => part?.trim())
      .filter((part): part is string => Boolean(part))
      .join('\n\n') || undefined
  )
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

  const initialPending = useAppStore.getState().pendingWorktreeCreations[creationId]
  const usesPendingNativeChat = Boolean(
    structuredLaunch &&
    initialPending &&
    pendingCreationOpensNativeChat({ phase: initialPending.phase, request })
  )
  const sourceScope = pendingCreationChatDraftScopeKey(creationId)

  if (usesPendingNativeChat) {
    // Wait until the owner window is ready and has loaded the workspace before freezing final options and input.
    const prepared = await dispatchCreatedWorkspaceAgentLaunch({
      requestId: `${creationId}:prepare`,
      target,
      recoverablePrompt: () => {
        const currentPending = useAppStore.getState().pendingWorktreeCreations[creationId]
        const currentRequest = mergePendingStructuredRequest(currentPending, request)
        return buildRecoverablePrompt(
          currentRequest,
          currentPending,
          snapshotCrossWindowComposerDraft(sourceScope)
        )
      },
      payload: {
        kind: 'worktree-creation-prepare',
        creationId,
        repoId: request.repoId
      }
    })
    if (!prepared.ok) {
      return
    }
  }

  // In one synchronous turn: capture the single authoritative snapshot (options, held message, queue, draft)
  // and retire the pending pane so no late change can diverge from what the owner creates.
  const state = useAppStore.getState()
  const pending = state.pendingWorktreeCreations[creationId]
  if (usesPendingNativeChat && !pending) {
    return
  }
  const effectiveRequest = structuredLaunch
    ? mergePendingStructuredRequest(pending, request)
    : request
  const finalDraft = usesPendingNativeChat
    ? snapshotCrossWindowComposerDraft(sourceScope)
    : undefined
  const sentHeld = Boolean(
    usesPendingNativeChat &&
    pending &&
    pendingCreationHeldChatMessage({ ...pending, request }) !== null
  )
  const finalQueuedMessages = usesPendingNativeChat ? (pending?.queuedChatMessages ?? []) : []
  const serializedQueuedMessages = serializeQueuedMessages(finalQueuedMessages)
  const sourceStagedPaths = usesPendingNativeChat
    ? new Set(getNativeChatStagedFilePaths(sourceScope))
    : new Set<string>()
  const heldStagedPaths =
    structuredLaunch && sentHeld
      ? stagedInputPaths(sourceStagedPaths, {
          text: effectiveRequest.quickPrompt,
          attachments: pending?.heldChatAttachments
        })
      : []
  const inputStagedPathsSet = new Set<string>()
  if (finalDraft) {
    for (const path of stagedInputPaths(sourceStagedPaths, {
      text: finalDraft.text,
      attachments: finalDraft.images
    })) {
      inputStagedPathsSet.add(path)
    }
    for (const path of Object.values(finalDraft.pastedTextFiles ?? {})) {
      if (sourceStagedPaths.has(path)) {
        inputStagedPathsSet.add(path)
      }
    }
  }
  for (const message of finalQueuedMessages) {
    for (const path of stagedInputPaths(sourceStagedPaths, {
      text: message.text,
      attachments: message.attachments
    })) {
      inputStagedPathsSet.add(path)
    }
  }
  const inputStagedPaths = [...inputStagedPathsSet]
  const hasPendingChatInput = Boolean(
    usesPendingNativeChat &&
    (finalDraft ||
      finalQueuedMessages.length > 0 ||
      pending?.heldChatAttachments?.length ||
      pending?.heldChatSkills?.length ||
      heldStagedPaths.length > 0 ||
      inputStagedPaths.length > 0)
  )

  if (usesPendingNativeChat) {
    if (heldStagedPaths.length > 0 || inputStagedPaths.length > 0) {
      // Owner window now holds staging and release of these files; don't unlink them when pending clears here.
      detachNativeChatStagedFiles(sourceScope)
    }
    useAppStore.getState().removePendingWorktreeCreation(creationId, { cleanupVm: false })
  }

  const resolvedStartupPlan =
    effectiveRequest.startupPlan ?? effectiveRequest.creationStartup?.legacy().startupPlan ?? null
  const launchToken = startupOpt?.launchToken ?? resolvedStartupPlan?.launchToken
  const isPairedHost =
    parseExecutionHostId(creationHostId)?.kind === 'runtime' ||
    Boolean(runtimeEnvironmentIdOrLocalUnlessTwin(state, result.worktree.id))
  const launchDraftPrompt = effectiveRequest.launchDraftPrompt
  const recoverablePrompt = buildRecoverablePrompt(effectiveRequest, pending, finalDraft)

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
      ...(finalDraft ? { composerDraft: finalDraft } : {}),
      ...(serializedQueuedMessages ? { queuedChatMessages: serializedQueuedMessages } : {}),
      ...(inputStagedPaths.length > 0 ? { inputStagedAttachmentPaths: inputStagedPaths } : {}),
      ...(effectiveRequest.ephemeralVmRecipe ? { ephemeralVmRecipe: true } : {}),
      ...(isPairedHost ? { isPairedHost: true } : {})
    }
  })
  if (dispatched.ok && !usesPendingNativeChat && heldStagedPaths.length > 0) {
    detachNativeChatStagedFiles(sourceScope)
  }
}
