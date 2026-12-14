import { readNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import {
  detachNativeChatStagedFiles,
  getNativeChatStagedFilePaths
} from '@/components/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  pendingCreationChatDraftScopeKey,
  pendingCreationOpensNativeChat,
  withPendingChatInput,
  type WorktreeCreationRequest
} from '@/lib/workspace/creation/pending-worktree-creation'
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

  if (structuredLaunch) {
    // Freeze pending chat sends and edits before snapshotting so nothing lands during the cross-window round-trip.
    useAppStore.getState().updatePendingWorktreeCreation(creationId, {
      worktreeId: result.worktree.id,
      chatInputHandedOff: true,
      chatInputReadOnly: true,
      chatHandedOffAt: Date.now()
    })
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
  const rawComposerDraft = usesPendingNativeChat
    ? readNativeChatComposerDraft(sourceScope)
    : undefined
  const hasComposerDraft = Boolean(
    rawComposerDraft &&
    (rawComposerDraft.text !== '' ||
      rawComposerDraft.images.length > 0 ||
      (rawComposerDraft.pastedTextFiles &&
        Object.keys(rawComposerDraft.pastedTextFiles).length > 0))
  )
  const composerDraft =
    rawComposerDraft && hasComposerDraft
      ? {
          text: rawComposerDraft.text,
          ...(rawComposerDraft.pastedTextFiles &&
          Object.keys(rawComposerDraft.pastedTextFiles).length > 0
            ? { pastedTextFiles: rawComposerDraft.pastedTextFiles }
            : {}),
          ...(rawComposerDraft.images.length > 0
            ? {
                images: rawComposerDraft.images.map(
                  ({ id, path, connectionId, unavailableName }) => ({
                    id,
                    path,
                    ...(connectionId ? { connectionId } : {}),
                    ...(unavailableName !== undefined ? { unavailableName } : {})
                  })
                )
              }
            : {})
        }
      : undefined
  const queuedChatMessages =
    usesPendingNativeChat && pending?.queuedChatMessages?.length
      ? pending.queuedChatMessages.map(({ id, text, attachments, skills }) => ({
          id,
          text,
          ...(attachments?.length
            ? {
                attachments: attachments.map(
                  ({ id: attId, path, connectionId, unavailableName }) => ({
                    id: attId,
                    path,
                    ...(connectionId ? { connectionId } : {}),
                    ...(unavailableName !== undefined ? { unavailableName } : {})
                  })
                )
              }
            : {}),
          ...(skills?.length ? { skills } : {})
        }))
      : undefined
  const stagedAttachmentPaths = structuredLaunch ? getNativeChatStagedFilePaths(sourceScope) : []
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
  if (dispatched.ok && stagedAttachmentPaths.length > 0) {
    // Owner window now holds staging and release of these files; don't unlink them when pending clears here.
    detachNativeChatStagedFiles(sourceScope)
  }
}
