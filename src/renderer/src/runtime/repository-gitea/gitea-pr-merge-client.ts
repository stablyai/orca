import type {
  GiteaMergeMethod,
  GiteaMergePrResult,
  GiteaPrDetails
} from '#shared/source-control/gitea/gitea-pr-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { Repo } from '#shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { hostedReviewRepoOwnerTarget } from '@/store/slices/hosted-review/hosted-review-cache-state'
import { buildGiteaMergeRpcParams, giteaRepoSelector } from './gitea-pr-merge-request'

/** A merge waits on the server's own git work, not on the caller's patience. */
const GITEA_MERGE_TIMEOUT_MS = 60_000
const GITEA_DETAILS_TIMEOUT_MS = 30_000

export function giteaActionTarget(repo: Repo): RuntimeClientTarget {
  return hostedReviewRepoOwnerTarget(repo)
}

/** The repository's own answer: merge settings, current head, and the state a merge would meet. */
export async function readGiteaPrMergeDetails(
  repo: Repo,
  number: number,
  /** `wakeWslDistro` is set only by a retry the user asked for; opening a panel never boots a stopped distro. */
  options: { wakeWslDistro?: boolean } = {}
): Promise<GiteaPrDetails | null> {
  return callRuntimeRpc<GiteaPrDetails | null>(
    giteaActionTarget(repo),
    'gitea.prDetails',
    {
      repo: giteaRepoSelector(repo),
      number,
      ...(options.wakeWslDistro ? { wakeWslDistro: true } : {})
    },
    { timeoutMs: GITEA_DETAILS_TIMEOUT_MS }
  )
}

/**
 * Merges with the head on screen. Nothing is sent without a head, because the host can only refuse a
 * merge it can compare against the commit the user actually reviewed.
 */
export async function mergeGiteaPr(args: {
  repo: Repo
  number: number
  method: GiteaMergeMethod | null | undefined
  headSha: string | null | undefined
}): Promise<GiteaMergePrResult> {
  const params = buildGiteaMergeRpcParams(args)
  if (!params) {
    return {
      ok: false,
      code: 'unknown',
      error: translate(
        'sourceControl.gitea.merge.headUnknown',
        'Refresh the pull request before merging: its latest commit is not loaded yet.'
      )
    }
  }
  try {
    return await callRuntimeRpc<GiteaMergePrResult>(
      giteaActionTarget(args.repo),
      'gitea.mergePR',
      params,
      { timeoutMs: GITEA_MERGE_TIMEOUT_MS }
    )
  } catch (error) {
    return {
      ok: false,
      code: 'unknown',
      error: error instanceof Error ? error.message : 'Merge failed'
    }
  }
}
