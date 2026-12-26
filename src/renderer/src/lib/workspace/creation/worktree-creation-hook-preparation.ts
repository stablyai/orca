import {
  pickApprovedSetupHashes,
  type ApprovedSetupHashes
} from '../../../../../shared/worktree/creation/approved-setup-hashes'
import { useAppStore } from '@/store/index'
import {
  pendingCreationChatDraftScopeKey,
  type WorktreeCreationRequest
} from './pending-worktree-creation'
import { setupHooksCreateSource } from '../../../../../shared/worktree/setup-hooks-create-source'
import {
  ensureHooksConfirmed,
  readAndConfirmRuntimeIssueCommand
} from '../../../runtime/repo-hooks/ensure-hooks-confirmed'
import { confirmWorkspaceSetupDecision } from './setup/workspace-setup-trust'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { promptTextContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import {
  buildLinkedItemDraftPrompt,
  buildTrustedComposerIssueCommand
} from './composer-issue-command'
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
  const confirmHook = (kind: 'setup' | 'vmRecipe'): Promise<'run' | 'skip'> =>
    ensureHooksConfirmed(
      useAppStore.getState,
      request.repoId,
      kind,
      preparation.executionHostId,
      undefined,
      isCancelled,
      undefined,
      undefined,
      trustContext
    )
  const confirmed = await confirmWorkspaceSetupDecision(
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
  if (preparation.issueCommand && preparation.executionHostId && trustDecision !== 'skip') {
    const confirmed = await readAndConfirmRuntimeIssueCommand(
      useAppStore.getState,
      request.repoId,
      preparation.executionHostId,
      isCancelled,
      trustContext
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
  }

  let launchRequest = request
  const { draftTemplate } = preparation
  // Declining setup scripts says nothing about a review prompt, which runs nothing.
  if (
    draftTemplate &&
    preparation.executionHostId &&
    (draftTemplate.kind === 'review' || trustDecision !== 'skip')
  ) {
    const confirmed = await readAndConfirmRuntimeIssueCommand(
      useAppStore.getState,
      request.repoId,
      preparation.executionHostId,
      isCancelled,
      trustContext,
      // A prompt approval must not also let the same text run in a shell.
      draftTemplate.kind === 'review' ? 'reviewCommand' : 'issuePrompt'
    )
    if (isCancelled()) {
      return null
    }
    const draft = buildLinkedItemDraftPrompt({ ...draftTemplate, ...confirmed })
    if (draft) {
      launchRequest = withDraftPrompt(request, draft)
      if (request.launchDraftPrompt && request.agentLaunchRoute === 'structured-native-chat') {
        replaceSeededChatDraft(creationId, request.launchDraftPrompt, draft)
      }
    }
  }

  if (preparation.confirmVmRecipe) {
    const decision = await confirmHook('vmRecipe')
    if (isCancelled()) {
      return null
    }
    if (decision === 'skip') {
      useAppStore.getState().removePendingWorktreeCreation(creationId)
      return null
    }
  }

  const prepared: WorktreeCreationRequest = {
    ...launchRequest,
    hookPreparation: undefined,
    executionHostId: request.executionHostId ?? preparation.executionHostId,
    setupDecision,
    ...pickApprovedSetupHashes(confirmed),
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
    'setupOnly' | 'ephemeralVmRecipe' | keyof ApprovedSetupHashes
  >
): { setupOnly?: boolean; hookTrustContext?: 'vm' } & ApprovedSetupHashes {
  return {
    setupOnly: request.setupOnly,
    ...pickApprovedSetupHashes(request),
    ...(request.ephemeralVmRecipe ? { hookTrustContext: 'vm' as const } : {})
  }
}
