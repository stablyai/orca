import {
  pickCheckedSetupApproval,
  type CheckedSetupApproval
} from '../../../../../shared/worktree/creation/approved-setup-hashes'
import { useAppStore } from '@/store/index'
import {
  beginVmEnvironmentCheckRun,
  endVmEnvironmentCheckRun
} from '@/runtime/ephemeral-vm/ephemeral-vm-environment-check-decision'
import type { WorktreeCreationRequest } from './pending-worktree-creation'
import { setupHooksCreateSource } from '../../../../../shared/worktree/setup-hooks-create-source'
import {
  ensureHooksApproved,
  readAndConfirmRuntimeIssueCommand
} from '../../../runtime/repo-hooks/ensure-hooks-confirmed'
import { confirmWorkspaceSetupDecision } from './setup/workspace-setup-trust'
import { buildTrustedComposerIssueCommand } from './composer-issue-command'
import { getInitialWorktreeCreationPhase } from './worktree-creation-flow-startup'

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
  const setupSignal =
    request.ephemeralVmRecipe && !preparation.keepsSetupAnswer
      ? beginVmEnvironmentCheckRun(creationId)
      : undefined
  const confirmed = preparation.keepsSetupAnswer
    ? { setupDecision: request.setupDecision, trustDecision: undefined }
    : await confirmWorkspaceSetupDecision(
        useAppStore.getState,
        request.repoId,
        request.setupDecision,
        preparation.executionHostId,
        isCancelled,
        setupSignal,
        setupHooksCreateSource(request),
        trustContext
      ).finally(() => {
        if (setupSignal) {
          endVmEnvironmentCheckRun(creationId, setupSignal)
        }
      })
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
    ...request,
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
