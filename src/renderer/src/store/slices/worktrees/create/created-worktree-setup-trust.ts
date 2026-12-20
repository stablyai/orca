import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import { confirmCreatedWorktreeSetupContent } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import { showHookSkippedWarningToast } from '@/runtime/repo-hooks/hook-script-confirmation'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  isRepoOnCatalogHost,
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
  result: Pick<CreateWorktreeResult, 'setupTrustMismatch' | 'worktree'>,
  target: RuntimeClientTarget,
  context: 'workspace' | 'vm' = 'workspace',
  desktop?: { isCancelled: () => boolean; reserveFirstTab: boolean }
): Promise<'blocked' | void> | undefined {
  const mismatch = result.setupTrustMismatch
  if (!mismatch) {
    return
  }
  return reviewCreatedWorktreeSetup(
    {
      getState,
      repoId,
      hostId,
      worktreeId: result.worktree.id,
      target,
      context,
      desktop: desktop ? { ...desktop, instanceId: result.worktree.instanceId ?? '' } : undefined
    },
    mismatch.scriptContent
  )
}

type CreatedWorktreeSetupReview = {
  desktop?: { isCancelled: () => boolean; reserveFirstTab: boolean; instanceId: string }
  getState: () => AppState
  repoId: string
  hostId: ExecutionHostId | undefined
  worktreeId: string
  target: RuntimeClientTarget
  context: 'workspace' | 'vm'
}

async function reviewCreatedWorktreeSetup(
  review: CreatedWorktreeSetupReview,
  scriptContent: string
): Promise<'blocked' | void> {
  const desktop = review.desktop
  const cancelled = desktop
    ? () => {
        const owners = review.getState().repos.filter((repo) => repo.id === review.repoId)
        return (
          desktop.isCancelled() ||
          owners.length !== 1 ||
          !isRepoOnCatalogHost(owners[0]) ||
          !desktop.instanceId ||
          review.getState().getKnownWorktreeById(review.worktreeId, 'local')?.instanceId !==
            desktop.instanceId
        )
      }
    : undefined
  const controller = new AbortController()
  const unsubscribe = cancelled
    ? subscribeAppStoreKeys(['pendingWorktreeCreations', 'repos', 'worktreesByRepo'], () => {
        if (cancelled()) {
          controller.abort()
        }
      })
    : undefined
  try {
    const approval = await confirmCreatedWorktreeSetupContent(
      review.getState,
      review.repoId,
      scriptContent,
      review.hostId,
      'created-branch',
      review.context,
      cancelled,
      controller.signal
    )
    if (cancelled?.()) {
      return 'blocked'
    }
    if (approval.decision !== 'run' || approval.approvedContentHash === undefined) {
      showSetupSkippedToast(review, scriptContent)
      return
    }
    const running = runApprovedWorktreeSetup(review.target, {
      worktreeId: review.worktreeId,
      approvedSetupHash: approval.approvedContentHash,
      ...(desktop
        ? {
            desktopCreate: {
              instanceId: desktop.instanceId,
              reserveFirstTab: desktop.reserveFirstTab
            }
          }
        : {})
    })
    const outcome = desktop
      ? await Promise.race([
          running,
          new Promise<undefined>((resolve) => {
            if (controller.signal.aborted) {
              resolve(undefined)
            } else {
              controller.signal.addEventListener('abort', () => resolve(undefined), { once: true })
            }
          })
        ])
      : await running
    if (!outcome || cancelled?.()) {
      return 'blocked'
    }
    if (outcome.status === 'mismatch') {
      if (desktop) {
        // Keep the launch pending until the user decides about the new content.
        unsubscribe?.()
        return await reviewCreatedWorktreeSetup(review, outcome.setupTrustMismatch.scriptContent)
      }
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
    if (desktop && outcome.status === 'not_configured') {
      toast.error(translate('runtime.health.setupFailed', 'Setup failed'))
    }
    if (outcome.status !== 'started') {
      return 'blocked'
    }
  } catch (error) {
    console.error('Failed to run the approved workspace setup:', error)
    toast.error(
      desktop
        ? translate('runtime.health.setupFailed', 'Setup failed')
        : translate('worktree.setupTrust.runFailed', 'Could not start setup.')
    )
    return 'blocked'
  } finally {
    unsubscribe?.()
  }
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
      onClick: () => {
        void reviewCreatedWorktreeSetup(
          {
            ...review,
            desktop: review.desktop ? { ...review.desktop, isCancelled: () => false } : undefined
          },
          scriptContent
        )
      }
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
      ? callRuntimeRpc<RunApprovedWorktreeSetupResult>(target, 'worktree.runApprovedSetup', {
          worktree: toRuntimeWorktreeSelector(args.worktreeId),
          approvedSetupHash: args.approvedSetupHash
        })
      : { status: 'unsupported' }
  }
  const run = window.api.worktrees.runApprovedSetup
  return run ? run(args) : { status: 'unsupported' }
}
