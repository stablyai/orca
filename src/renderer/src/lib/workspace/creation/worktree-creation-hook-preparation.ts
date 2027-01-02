import {
  pickCheckedSetupApproval,
  type CheckedSetupApproval
} from '../../../../../shared/worktree/creation/approved-setup-hashes'
import { useAppStore } from '@/store/index'
import type { WorktreeCreationRequest } from './pending-worktree-creation'
import { setupHooksCreateSource } from '../../../../../shared/worktree/setup-hooks-create-source'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { findHookRepo } from '@/runtime/repo-hooks/hook-owner-resolution'
import { showHookSkippedWarningToast } from '@/runtime/repo-hooks/hook-trust-prompt-queue'
import {
  ensureHooksApproved,
  readAndConfirmRuntimeIssueCommand
} from '../../../runtime/repo-hooks/ensure-hooks-confirmed'
import { confirmWorkspaceSetupDecision } from './setup/workspace-setup-trust'
import {
  issueCommandTemplateUsesBareIssueNumber,
  resolveTrustedComposerIssueCommand
} from './composer-issue-command'
import { getInitialWorktreeCreationPhase } from './worktree-creation-flow-startup'

const ISSUE_NUMBER_TEMPLATE_TOKEN = '{{issue}}'
const ARTIFACT_URL_TEMPLATE_TOKEN = '{{artifact_url}}'

function showCrossRepoIssueCommandSkippedToast(repoId: string, hostId: ExecutionHostId): void {
  const repoName = findHookRepo(useAppStore.getState(), repoId, hostId)?.displayName?.trim()
  showHookSkippedWarningToast({
    id: `cross-repo-issue-command-skipped:${repoId}:${hostId}`,
    message: repoName
      ? translate(
          'worktree.issueCommand.skippedCrossRepoPlaceholderTitle',
          'Skipped issue command for {{repo}}',
          { repo: repoName }
        )
      : translate(
          'worktree.issueCommand.skippedCrossRepoPlaceholderTitleFallback',
          'Skipped repository issue command'
        ),
    description: translate(
      'worktree.issueCommand.skippedCrossRepoPlaceholderDescription',
      "This repository's issue command uses {{issue}}, which only matches issues from the same repository. Replace it with {{artifact_url}} to run it across projects.",
      { issue: ISSUE_NUMBER_TEMPLATE_TOKEN, artifact_url: ARTIFACT_URL_TEMPLATE_TOKEN }
    )
  })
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
      issueCommandAllowedOnce,
      preparation.issueCommand.issueNumberMatchesTargetRepo === false
        ? (template) => !issueCommandTemplateUsesBareIssueNumber(template)
        : undefined
    )
    if (isCancelled()) {
      return null
    }
    const resolvedIssueCommand = resolveTrustedComposerIssueCommand({
      ...preparation.issueCommand,
      enabled: true,
      template: confirmed.template,
      trustDecision: confirmed.trustDecision
    })
    if (resolvedIssueCommand.status === 'run') {
      issueCommand = resolvedIssueCommand.issueCommand
    } else if (resolvedIssueCommand.status === 'skipped-cross-repo-issue-number') {
      showCrossRepoIssueCommandSkippedToast(request.repoId, preparation.executionHostId)
    }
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
