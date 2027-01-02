import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import { confirmCreatedWorktreeSetupContent } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import { findHookRepo } from '@/runtime/repo-hooks/hook-owner-resolution'
import { showHookSkippedWarningToast } from '@/runtime/repo-hooks/hook-script-confirmation'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type { FolderWorkspaceStartupRefusal } from '@/store/repos/repo-state'
import type { FolderWorkspaceCreateResult } from '#shared/folder-workspaces/folder-workspace-create'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { projectGroupHookTrustKey } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  WORKTREE_RUN_APPROVED_SETUP_RUNTIME_CAPABILITY,
  PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY
} from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type {
  CreateWorktreeResult,
  RunApprovedWorktreeSetupArgs,
  RunApprovedWorktreeSetupResult
} from '../../../../../../shared/worktree/create-types'

/**
 * The host created the workspace but skipped setup because its branch's commands differ from the
 * approved ones. Show those commands; approving runs them in the workspace, declining leaves a
 * toast that reopens the review.
 */
export function reviewSetupTrustMismatch(
  getState: () => AppState,
  repoId: string,
  hostId: ExecutionHostId | undefined,
  result: Pick<CreateWorktreeResult, 'setupTrustMismatch'> & { worktree: { id: string } },
  target: RuntimeClientTarget,
  context: 'workspace' | 'vm' = 'workspace'
): void {
  const mismatch = result.setupTrustMismatch
  if (!mismatch) {
    return
  }
  reviewCreatedWorktreeSetup(
    { getState, repoId, hostId, worktreeId: result.worktree.id, target, context },
    mismatch.scriptContent
  )
}

export function reviewFolderSetupTrustMismatch(
  getState: () => AppState,
  projectGroup: ProjectGroup,
  result: FolderWorkspaceCreateResult | FolderWorkspaceStartupRefusal,
  runtimeEnvironmentId: string | null
): void {
  const folderId =
    'createdFolderWorkspaceId' in result
      ? result.createdFolderWorkspaceId
      : result.folderWorkspace.id
  reviewSetupTrustMismatch(
    getState,
    projectGroupHookTrustKey(projectGroup),
    getRepoExecutionHostId(projectGroup),
    {
      setupTrustMismatch: result.setupTrustMismatch,
      worktree: { id: folderWorkspaceKey(folderId) }
    },
    runtimeTargetForOwnerEnvironment(runtimeEnvironmentId)
  )
}

/** The workspace is there without its setup, which could not be read to ask for approval. */
export function warnSetupNotChecked(
  state: Pick<AppState, 'repos' | 'projectGroups'>,
  repoId: string,
  hostId: ExecutionHostId | undefined,
  reason: true | 'unreadable'
): void {
  const repo = findHookRepo(state, repoId, hostId)?.displayName ?? ''
  showHookSkippedWarningToast({
    // One warning per project, however many workspaces are being created.
    id: `setup-not-checked:${hostId}:${repoId}`,
    message:
      reason === 'unreadable'
        ? translate(
            'worktree.setupTrust.unreadable',
            "Setup from orca.yaml didn't run for {{repo}}: the file is broken or can't be read.",
            { repo }
          )
        : translate(
            'worktree.setupTrust.checkFailed',
            "Setup didn't run: Orca couldn't check the setup for {{repo}}.",
            { repo }
          )
  })
}

type CreatedWorktreeSetupReview = {
  getState: () => AppState
  repoId: string
  hostId: ExecutionHostId | undefined
  worktreeId: string
  target: RuntimeClientTarget
  context: 'workspace' | 'vm'
}

function reviewCreatedWorktreeSetup(
  review: CreatedWorktreeSetupReview,
  scriptContent: string
): void {
  void (async () => {
    const approval = await confirmCreatedWorktreeSetupContent(
      review.getState,
      review.repoId,
      scriptContent,
      review.hostId,
      'created-branch',
      review.context
    )
    if (approval.decision !== 'run' || approval.approvedContentHash === undefined) {
      showSetupSkippedToast(review, scriptContent)
      return
    }
    const outcome = await runApprovedWorktreeSetup(review.target, {
      worktreeId: review.worktreeId,
      approvedSetupHash: approval.approvedContentHash
    })
    if (outcome.status === 'mismatch') {
      // The file changed again after the review; offer the new content rather than run the old.
      showSetupSkippedToast(review, outcome.setupTrustMismatch.scriptContent, 'changed-again')
    } else if (outcome.status === 'unsupported') {
      toast.warning(
        translate(
          'worktree.setupTrust.hostUnsupported',
          'Approved. Update Orca on the workspace host to run setup for an existing workspace.'
        )
      )
    }
  })().catch((error: unknown) => {
    console.error('Failed to run the approved workspace setup:', error)
    toast.error(translate('worktree.setupTrust.runFailed', 'Could not start setup.'))
  })
}

function showSetupSkippedToast(
  review: CreatedWorktreeSetupReview,
  scriptContent: string,
  reason: 'declined' | 'changed-again' = 'declined'
): void {
  showHookSkippedWarningToast({
    message:
      reason === 'changed-again'
        ? translate(
            'worktree.setupTrust.changedAgain',
            "Setup didn't run: this workspace's orca.yaml changed again since you reviewed it."
          )
        : translate(
            'worktree.setupTrust.createdBranchSkipped',
            "Setup didn't run: this workspace's branch has different orca.yaml setup commands than the ones you approved."
          ),
    action: {
      label: translate('worktree.setupTrust.reviewAction', 'Review setup'),
      onClick: () => reviewCreatedWorktreeSetup(review, scriptContent)
    }
  })
}

async function runApprovedWorktreeSetup(
  target: RuntimeClientTarget,
  args: RunApprovedWorktreeSetupArgs
): Promise<RunApprovedWorktreeSetupResult> {
  if (target.kind === 'environment') {
    const supported = await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      args.worktreeId.startsWith('folder:')
        ? PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY
        : WORKTREE_RUN_APPROVED_SETUP_RUNTIME_CAPABILITY
    ).catch(() => false)
    return supported
      ? callRuntimeRpc(target, 'worktree.runApprovedSetup', {
          worktree: toRuntimeWorktreeSelector(args.worktreeId),
          approvedSetupHash: args.approvedSetupHash
        })
      : { status: 'unsupported' }
  }
  const run = window.api.worktrees.runApprovedSetup
  return run ? run(args) : { status: 'unsupported' }
}
