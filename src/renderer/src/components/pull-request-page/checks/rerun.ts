import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  getGitHubRuntimeRepoId,
  type GitHubRuntimeHost
} from '@/lib/work-items/github/github-source-runtime-context'
import { translate } from '@/i18n/i18n'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '#shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { GitHubChecksTabState } from '../../github/github-checks-tab-state'
import {
  codeHostErrorText,
  isCodeHostUnavailable
} from '@/lib/source-control/remote/code-host-error-copy'

/** The checks tab mints one of these per context; only its reference identity is ever read. */
type ChecksContextOwner = GitHubChecksTabState['contextOwner']

export async function rerunPullRequestChecks(args: {
  canUseChecksRepoContext: boolean
  rerunning: boolean
  committedChecksContextOwnerRef: { current: ChecksContextOwner }
  setRerunningOwner: (
    value:
      | ChecksContextOwner
      | null
      | ((current: ChecksContextOwner | null) => ChecksContextOwner | null)
  ) => void
  runtimeHost: GitHubRuntimeHost | null
  sourceContext?: TaskSourceContext | null
  repoId: string | null
  repoPath: string | null
  item: GitHubWorkItem
  headSha: string | undefined
  expectedHeadSha: string | undefined
  prRepo: GitHubOwnerRepo | null
  failedOnly: boolean
  mountedRef: { current: boolean }
  handleRefresh: (expectedContextOwner?: ChecksContextOwner) => Promise<PRCheckDetail[] | null>
}): Promise<void> {
  if (!args.canUseChecksRepoContext || args.rerunning) {
    return
  }
  const rerunContextOwner = args.committedChecksContextOwnerRef.current
  args.setRerunningOwner(rerunContextOwner)
  try {
    const result = args.runtimeHost
      ? await callRuntimeRpc(
          { kind: 'environment', environmentId: args.runtimeHost.environmentId },
          'github.rerunPRChecks',
          {
            repo: getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? args.item.repoId),
            prNumber: args.item.number,
            headSha: args.headSha,
            expectedHeadSha: args.expectedHeadSha,
            failedOnly: args.failedOnly,
            prRepo: args.prRepo
          },
          { timeoutMs: 30_000 }
        )
      : await window.api.gh.rerunPRChecks({
          repoPath: args.repoPath ?? '',
          repoId: args.repoId ?? undefined,
          sourceContext: args.sourceContext,
          prNumber: args.item.number,
          headSha: args.headSha,
          expectedHeadSha: args.expectedHeadSha,
          failedOnly: args.failedOnly,
          prRepo: args.prRepo
        })
    if (
      !args.mountedRef.current ||
      args.committedChecksContextOwnerRef.current !== rerunContextOwner
    ) {
      return
    }
    if (!result.ok) {
      toast.error(codeHostErrorText(result))
      // Other runs may have started; a partial start carries no code.
      if (!isCodeHostUnavailable(result)) {
        await args.handleRefresh(rerunContextOwner)
      }
      return
    }
    toast.success(
      result.count === 1
        ? translate('auto.components.PullRequestPage.5963a6a852', 'Check rerun requested')
        : translate('auto.components.PullRequestPage.18f2af42ac', 'Check reruns requested')
    )
    await args.handleRefresh(rerunContextOwner)
  } catch (err) {
    if (
      args.mountedRef.current &&
      args.committedChecksContextOwnerRef.current === rerunContextOwner
    ) {
      toast.error(
        readIpcErrorDetail(err) ??
          translate('auto.components.PullRequestPage.788a782bb0', 'Failed to rerun checks')
      )
    }
  } finally {
    if (args.mountedRef.current) {
      args.setRerunningOwner((current) => (current === rerunContextOwner ? null : current))
    }
  }
}
