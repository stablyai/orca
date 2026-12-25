import {
  pickApprovedSetupHashes,
  type ApprovedSetupHashes
} from '../../../../../shared/worktree/creation/approved-setup-hashes'
import { useAppStore } from '@/store/index'
import type { WorktreeCreationRequest } from './pending-worktree-creation'
import { setupHooksCreateSource } from '../../../../../shared/worktree/setup-hooks-create-source'
import {
  ensureHooksApproved,
  readAndConfirmRuntimeIssueCommand
} from '../../../runtime/repo-hooks/ensure-hooks-confirmed'
import { confirmWorkspaceSetupDecision } from './setup/workspace-setup-trust'
import { buildTrustedComposerIssueCommand } from './composer-issue-command'
import { getInitialWorktreeCreationPhase } from './worktree-creation-flow-startup'
import { translate } from '@/i18n/i18n'

export async function prepareWorktreeCreationHooks(
  creationId: string,
  request: WorktreeCreationRequest
): Promise<WorktreeCreationRequest | null> {
  const preparation = request.hookPreparation
  if (!preparation) {
    return request
  }

  const trustContext = request.ephemeralVmRecipe ? 'vm' : 'workspace'
  const shortcutRecipe = request.ephemeralVmRecipe?.fromVmShortcut === true
  const isCancelled = (): boolean => !useAppStore.getState().pendingWorktreeCreations[creationId]
  const confirmVmRecipe = () =>
    ensureHooksApproved(
      useAppStore.getState,
      request.repoId,
      'vmRecipe',
      preparation.executionHostId,
      undefined,
      isCancelled,
      undefined,
      undefined,
      trustContext,
      undefined,
      undefined,
      shortcutRecipe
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
      useAppStore.getState(),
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

  let ephemeralVmRecipe = request.ephemeralVmRecipe
  if (preparation.confirmVmRecipe) {
    const approval = await confirmVmRecipe()
    if (isCancelled()) {
      return null
    }
    const unusableApproval =
      approval.decision === 'run'
        ? !approval.approvedContentHash && !approval.repoWideTrusted
        : approval.skipReason === 'inspection-failed' || approval.skipReason === 'save-failed'
    if (shortcutRecipe && unusableApproval) {
      throw new Error(
        translate(
          'workspace.vmShortcut.approvalFailed',
          'Could not confirm the VM recipe. Retry to review and approve it.'
        )
      )
    }
    if (approval.decision === 'skip') {
      useAppStore.getState().removePendingWorktreeCreation(creationId)
      return null
    }
    if (shortcutRecipe && ephemeralVmRecipe) {
      ephemeralVmRecipe = { ...ephemeralVmRecipe, approvedRecipeHash: approval.approvedContentHash }
    }
  }

  const prepared: WorktreeCreationRequest = {
    ...request,
    hookPreparation: undefined,
    executionHostId: request.executionHostId ?? preparation.executionHostId,
    setupDecision,
    ...pickApprovedSetupHashes(confirmed),
    ...(ephemeralVmRecipe ? { ephemeralVmRecipe } : {}),
    issueCommand
  }
  useAppStore.getState().updatePendingWorktreeCreation(creationId, {
    ...(!shortcutRecipe ? { request: prepared } : {}),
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
