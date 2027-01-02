import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getGitHubRuntimeRepoId } from '@/lib/work-items/github/github-source-runtime-context'
import type { PRCheckRequestContext } from './pr-check-request-context'
import type { GitHubChecksContextOwner } from './github-checks-tab-state'
import {
  codeHostErrorText,
  isCodeHostUnavailable
} from '@/lib/source-control/remote/code-host-error-copy'

type PRChecksRerun = PRCheckRequestContext & {
  rerunning: boolean
  failedOnly: boolean
  headSha: string | undefined
  expectedHeadSha: string | undefined
  committedChecksContextOwnerRef: { current: GitHubChecksContextOwner }
  setRerunningOwner: (
    value:
      | GitHubChecksContextOwner
      | null
      | ((current: GitHubChecksContextOwner | null) => GitHubChecksContextOwner | null)
  ) => void
  handleRefresh: (expectedContextOwner?: GitHubChecksContextOwner) => Promise<unknown>
}

/** Asks GitHub to run the checks again, then reads them anew. */
export async function rerunPRChecks(args: PRChecksRerun): Promise<void> {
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
    toast.success(result.count === 1 ? args.texts.rerunRequested() : args.texts.rerunsRequested())
    await args.handleRefresh(rerunContextOwner)
  } catch (err) {
    if (
      args.mountedRef.current &&
      args.committedChecksContextOwnerRef.current === rerunContextOwner
    ) {
      toast.error(readIpcErrorDetail(err) ?? args.texts.rerunFailed())
    }
  } finally {
    if (args.mountedRef.current) {
      args.setRerunningOwner((current) => (current === rerunContextOwner ? null : current))
    }
  }
}
