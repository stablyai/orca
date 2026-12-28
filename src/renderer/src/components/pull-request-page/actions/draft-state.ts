import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { notifyWorkItemDetailsMutation } from '@/components/github/github-work-item-comment-mutations'
import { assertRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  GITHUB_MARK_PR_DRAFT_UPDATE_REQUIRED_MESSAGE,
  GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
  GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE,
  MOBILE_GITHUB_MARK_PR_DRAFT_RUNTIME_CAPABILITY
} from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { getGitHubRuntimeRepoId } from '@/lib/work-items/github/github-source-runtime-context'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { translate } from '@/i18n/i18n'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

/** Moves an open PR to draft, or a draft PR to ready for review. */
export async function changePullRequestDraftState(args: {
  nextState: 'open' | 'draft'
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  prRepo: GitHubOwnerRepo | null
  mergeTarget: RuntimeClientTarget
  setDraftStatePending: (value: boolean) => void
  applyStatePatch: (state: GitHubWorkItem['state']) => void
  announce: (message: string) => void
  onMutated: () => void
}): Promise<void> {
  const toDraft = args.nextState === 'draft'
  args.setDraftStatePending(true)
  try {
    let result: Awaited<ReturnType<typeof window.api.gh.markPRReadyForReview>>
    if (args.mergeTarget.kind === 'environment') {
      await assertRuntimeEnvironmentCapability(
        args.mergeTarget.environmentId,
        // Hosts advertise the mobile capability exactly when they serve github.markPRDraft.
        toDraft
          ? MOBILE_GITHUB_MARK_PR_DRAFT_RUNTIME_CAPABILITY
          : GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
        toDraft
          ? GITHUB_MARK_PR_DRAFT_UPDATE_REQUIRED_MESSAGE
          : GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE
      )
      result = await callRuntimeRpc(
        args.mergeTarget,
        toDraft ? 'github.markPRDraft' : 'github.markPRReadyForReview',
        {
          repo: getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? args.item.repoId),
          prNumber: args.item.number,
          prRepo: args.prRepo
        },
        { timeoutMs: 30_000 }
      )
    } else {
      const localArgs = {
        repoPath: args.repoPath ?? '',
        repoId: args.repoId ?? undefined,
        sourceContext: args.sourceContext,
        prNumber: args.item.number,
        prRepo: args.prRepo
      }
      result = toDraft
        ? await window.api.gh.markPRDraft(localArgs)
        : await window.api.gh.markPRReadyForReview(localArgs)
    }
    if (!result.ok) {
      toast.error(codeHostErrorText(result))
      return
    }
    args.applyStatePatch(args.nextState)
    if (args.mergeTarget.kind === 'environment') {
      notifyWorkItemDetailsMutation(
        {
          repoPath: args.repoPath ?? '',
          repoId: args.item.repoId,
          sourceContext: args.sourceContext,
          type: 'pr',
          number: args.item.number
        },
        { local: false }
      )
    }
    args.announce(
      toDraft
        ? translate(
            'auto.components.PullRequestPage.convertedToDraft',
            'Pull request converted to draft'
          )
        : translate('auto.components.PullRequestPage.markedReady', 'Pull request marked ready')
    )
  } catch (err) {
    toast.error(
      readIpcErrorDetail(err) ??
        (toDraft
          ? translate(
              'auto.components.PullRequestPage.convertToDraftFailed',
              'Failed to convert to draft'
            )
          : translate('auto.components.PullRequestPage.markReadyFailed', 'Failed to mark ready'))
    )
  } finally {
    args.setDraftStatePending(false)
    args.onMutated()
  }
}
