import {
  pickCheckedSetupApproval,
  type CheckedSetupApproval
} from '../../../../../shared/worktree/creation/approved-setup-hashes'
import { useAppStore } from '@/store/index'
import {
  pendingCreationChatDraftScopeKey,
  type WorktreeCreationRequest
} from './pending-worktree-creation'
import { setupHooksCreateSource } from '../../../../../shared/worktree/setup-hooks-create-source'
import {
  ensureHooksApproved,
  readAndConfirmRuntimeIssueCommand
} from '../../../runtime/repo-hooks/ensure-hooks-confirmed'
import { confirmWorkspaceSetupDecision } from './setup/workspace-setup-trust'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { promptTextContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { buildReviewDraftPrompt, buildTrustedComposerIssueCommand } from './composer-issue-command'
import { getInitialWorktreeCreationPhase } from './worktree-creation-flow-startup'

/** The launch was planned around the linked URL at submit; plan it again around the repo's prompt. */
function withDraftPrompt(request: WorktreeCreationRequest, draft: string): WorktreeCreationRequest {
  const { creationStartup } = request
  const planned = creationStartup?.legacy
  const legacy: typeof planned =
    planned &&
    ((text, delivery, overrides) =>
      text === undefined ? planned(draft, 'draft', overrides) : planned(text, delivery, overrides))
  const rebuilt = request.startupPlan && legacy ? legacy() : null
  return {
    ...request,
    launchDraftPrompt: draft,
    promptDelivery: 'draft',
    ...(creationStartup && legacy ? { creationStartup: { ...creationStartup, legacy } } : {}),
    ...(rebuilt
      ? {
          startupPlan: rebuilt.startupPlan,
          startup:
            request.agentLaunchRoute === 'structured-native-chat'
              ? undefined
              : rebuilt.backendStartup
        }
      : {})
  }
}

/** The pending chat was seeded with the linked URL; keep anything the user typed since. */
function replaceSeededChatDraft(creationId: string, seeded: string, draft: string): void {
  const scope = pendingCreationChatDraftScopeKey(creationId)
  if (readNativeChatComposerDraft(scope).text === seeded) {
    updateNativeChatComposerDraft(
      scope,
      { text: draft, document: promptTextContent(draft) },
      'immediate'
    )
  }
}

export async function prepareWorktreeCreationHooks(
  creationId: string,
  request: WorktreeCreationRequest
): Promise<WorktreeCreationRequest | null> {
  const preparation = request.hookPreparation
  if (!preparation) {
    return request
  }

  const trustContext = request.ephemeralVmRecipe ? 'vm' : 'workspace'
  const isCancelled = (): boolean => !useAppStore.getState().pendingWorktreeCreations[creationId]
  const confirmVmRecipe = () =>
    ensureHooksApproved(
      useAppStore.getState,
      request.ephemeralVmRecipe?.sourceRepoId ?? request.repoId,
      'vmRecipe',
      'local',
      undefined,
      isCancelled,
      undefined,
      undefined,
      trustContext
    )
  const confirmed = preparation.keepsSetupAnswer
    ? { setupDecision: request.setupDecision, trustDecision: undefined }
    : await confirmWorkspaceSetupDecision(
        useAppStore.getState,
        request.repoId,
        request.setupDecision,
        preparation.executionHostId,
        isCancelled,
        undefined,
        setupHooksCreateSource(request),
        trustContext
      )
  if (confirmed === 'cancelled') {
    return null
  }

  const { setupDecision, trustDecision } = confirmed
  let issueCommand = request.issueCommand
  let issueCommandSource: WorktreeCreationRequest['issueCommandSource']
  let { issueCommandAllowedOnce } = request
  if (preparation.issueCommand && preparation.executionHostId && trustDecision !== 'skip') {
    const confirmed = await readAndConfirmRuntimeIssueCommand(
      useAppStore.getState,
      request.repoId,
      preparation.executionHostId,
      isCancelled,
      trustContext,
      issueCommandAllowedOnce
    )
    if (isCancelled()) {
      return null
    }
    issueCommand = buildTrustedComposerIssueCommand({
      ...preparation.issueCommand,
      enabled: true,
      template: confirmed.template,
      trustDecision: confirmed.trustDecision
    })
    // An unreadable command is left out of this attempt only; a declined one is not asked about again.
    if (confirmed.answer !== 'declined') {
      issueCommandSource = preparation.issueCommand
    }
    if (confirmed.answer === 'once') {
      issueCommandAllowedOnce = confirmed.template
    }
  }

  let launchRequest = request
  const { reviewPrompt } = preparation
  // Declining setup scripts says nothing about a review prompt, which runs nothing. A task typed on
  // the start page leaves no linked draft, and the template must never replace it.
  if (reviewPrompt && request.launchDraftPrompt && preparation.executionHostId) {
    const confirmed = await readAndConfirmRuntimeIssueCommand(
      useAppStore.getState,
      request.repoId,
      preparation.executionHostId,
      isCancelled,
      trustContext,
      undefined,
      'reviewCommand'
    )
    if (isCancelled()) {
      return null
    }
    const draft = buildReviewDraftPrompt({ ...reviewPrompt, ...confirmed })
    if (draft) {
      launchRequest = withDraftPrompt(request, draft)
      if (request.agentLaunchRoute === 'structured-native-chat') {
        replaceSeededChatDraft(creationId, request.launchDraftPrompt, draft)
      }
    }
  }

  let ephemeralVmRecipe = request.ephemeralVmRecipe
  if (preparation.confirmVmRecipe) {
    const approval = await confirmVmRecipe()
    if (isCancelled()) {
      return null
    }
    if (approval.decision === 'skip') {
      useAppStore.getState().removePendingWorktreeCreation(creationId)
      return null
    }
    if (ephemeralVmRecipe && approval.approvedContentHash) {
      ephemeralVmRecipe = {
        ...ephemeralVmRecipe,
        approvedRecipeHash: approval.approvedContentHash
      }
    }
  }

  const prepared: WorktreeCreationRequest = {
    ...launchRequest,
    ...(ephemeralVmRecipe ? { ephemeralVmRecipe } : {}),
    hookPreparation: undefined,
    issueCommandSource,
    issueCommandAllowedOnce,
    executionHostId: request.executionHostId ?? preparation.executionHostId,
    setupDecision,
    ...pickCheckedSetupApproval(confirmed),
    issueCommand
  }
  useAppStore.getState().updatePendingWorktreeCreation(creationId, {
    request: prepared,
    phase: getInitialWorktreeCreationPhase(prepared)
  })
  return prepared
}

/** Setup fields for the create call; the approved hash lets the host check the created branch. */
export function setupCreateArgs(
  request: Pick<
    WorktreeCreationRequest,
    'setupOnly' | 'ephemeralVmRecipe' | keyof CheckedSetupApproval
  >
): { setupOnly?: boolean; hookTrustContext?: 'vm' } & CheckedSetupApproval {
  return {
    setupOnly: request.setupOnly,
    ...pickCheckedSetupApproval(request),
    ...(request.ephemeralVmRecipe ? { hookTrustContext: 'vm' as const } : {})
  }
}
