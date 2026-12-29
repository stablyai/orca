import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { assertRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
  GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE
} from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { getGitHubRuntimeRepoId } from '@/lib/work-items/github/github-source-runtime-context'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { translate } from '@/i18n/i18n'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

export async function markPullRequestReadyForReview(args: {
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  prRepo: GitHubOwnerRepo | null
  mergeTarget: RuntimeClientTarget
  setReadyPending: (value: boolean) => void
  applyStatePatch: (state: GitHubWorkItem['state']) => void
  announce: (message: string) => void
  onMutated: () => void
}): Promise<void> {
  args.setReadyPending(true)
  try {
    let result: Awaited<ReturnType<typeof window.api.gh.markPRReadyForReview>>
    if (args.mergeTarget.kind === 'environment') {
      await assertRuntimeEnvironmentCapability(
        args.mergeTarget.environmentId,
        GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
        GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE
      )
      result = await callRuntimeRpc(
        args.mergeTarget,
        'github.markPRReadyForReview',
        {
          repo: getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? args.item.repoId),
          prNumber: args.item.number,
          prRepo: args.prRepo
        },
        { timeoutMs: 30_000 }
      )
    } else {
      result = await window.api.gh.markPRReadyForReview({
        repoPath: args.repoPath ?? '',
        repoId: args.repoId ?? undefined,
        sourceContext: args.sourceContext,
        prNumber: args.item.number,
        prRepo: args.prRepo
      })
    }
    if (!result.ok) {
      toast.error(codeHostErrorText(result))
      return
    }
    args.applyStatePatch('open')
    args.announce(
      translate('auto.components.PullRequestPage.markedReady', 'Pull request marked ready')
    )
  } catch (err) {
    toast.error(
      readIpcErrorDetail(err) ??
        translate('auto.components.PullRequestPage.markReadyFailed', 'Failed to mark ready')
    )
  } finally {
    args.setReadyPending(false)
    args.onMutated()
  }
}
