import { readPRCheckRefreshOwner } from '@/lib/source-control/checks/pr-check-refresh-owner'
import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getGitHubRuntimeRepoId } from '@/lib/work-items/github/github-source-runtime-context'
import {
  resetGitHubChecksTabForSource,
  updateGitHubChecksTabLocalChecks,
  type GitHubChecksContextOwner,
  type GitHubChecksTabState
} from '@/components/github/github-checks-tab-state'
import type { PRCheckRequestContext } from './pr-check-request-context'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { PRCheckDetail } from '#shared/github/checks/check-types'

type RefreshingOwner = { contextOwner: GitHubChecksContextOwner; requestId: number } | null

type PRChecksRefresh = PRCheckRequestContext & {
  expectedContextOwner?: GitHubChecksContextOwner
  committedChecksContextOwnerRef: { current: GitHubChecksContextOwner }
  nextChecksRefreshRequestIdRef: { current: number }
  activeChecksRefreshRequestIdRef: { current: number | null }
  setRefreshingOwner: (
    value: RefreshingOwner | ((current: RefreshingOwner) => RefreshingOwner)
  ) => void
  setChecksState: (updater: (current: GitHubChecksTabState) => GitHubChecksTabState) => void
  headSha: string | undefined
  onOwnerUpdated?: (item: GitHubWorkItem) => void
  onChecksUpdated: (checks: PRCheckDetail[], refreshedOwner?: GitHubWorkItem) => void
}

/** Reads the checks anew; null when the tab moved on, a newer refresh started or the read failed. */
export async function refreshPRChecks(args: PRChecksRefresh): Promise<PRCheckDetail[] | null> {
  if (!args.canUseChecksRepoContext) {
    toast.error(args.texts.refreshNeedsRepository())
    return null
  }
  const refreshContextOwner =
    args.expectedContextOwner ?? args.committedChecksContextOwnerRef.current
  if (args.committedChecksContextOwnerRef.current !== refreshContextOwner) {
    return null
  }
  const refreshRequestId = ++args.nextChecksRefreshRequestIdRef.current
  args.activeChecksRefreshRequestIdRef.current = refreshRequestId
  args.setRefreshingOwner({ contextOwner: refreshContextOwner, requestId: refreshRequestId })
  try {
    const observation = await readPRCheckRefreshOwner({
      repoPath: args.repoPath,
      repoId: args.repoId ?? args.item.repoId,
      sourceContext: args.sourceContext,
      ownerRepo: args.prRepo,
      item: args.item,
      accepts: () =>
        args.mountedRef.current &&
        args.committedChecksContextOwnerRef.current === refreshContextOwner &&
        args.activeChecksRefreshRequestIdRef.current === refreshRequestId
    })
    if (!observation.current()) {
      return null
    }
    if (observation.owner) {
      args.onOwnerUpdated?.(observation.owner)
    }
    const nextChecks = await (args.runtimeHost
      ? callRuntimeRpc(
          { kind: 'environment', environmentId: args.runtimeHost.environmentId },
          'github.prChecks',
          {
            repo: getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? args.item.repoId),
            prNumber: args.item.number,
            headSha: observation.owner?.headSha ?? args.headSha,
            prRepo: args.prRepo,
            noCache: true,
            // Refresh and rerun are user acts on the owning host too; older hosts drop it.
            wakeWslDistro: true
          },
          { timeoutMs: 30_000, ...observation.rpcOptions }
        )
      : window.api.gh.prChecks({
          repoPath: args.repoPath ?? '',
          repoId: args.repoId ?? undefined,
          sourceContext: args.sourceContext,
          prNumber: args.item.number,
          headSha: observation.owner?.headSha ?? args.headSha,
          prRepo: args.prRepo,
          noCache: true,
          // Refresh and rerun are user acts: they may start a stopped WSL distro.
          wakeWslDistro: true
        }))
    if (
      !observation.current() ||
      !args.mountedRef.current ||
      args.committedChecksContextOwnerRef.current !== refreshContextOwner ||
      args.activeChecksRefreshRequestIdRef.current !== refreshRequestId
    ) {
      return null
    }
    args.setChecksState((current) =>
      current.contextOwner === refreshContextOwner
        ? updateGitHubChecksTabLocalChecks(resetGitHubChecksTabForSource(current), nextChecks)
        : current
    )
    args.onChecksUpdated(nextChecks, observation.owner)
    return nextChecks
  } catch (err) {
    if (
      args.mountedRef.current &&
      args.committedChecksContextOwnerRef.current === refreshContextOwner &&
      args.activeChecksRefreshRequestIdRef.current === refreshRequestId
    ) {
      toast.error(readIpcErrorDetail(err) ?? args.texts.refreshFailed())
    }
    return null
  } finally {
    if (args.activeChecksRefreshRequestIdRef.current === refreshRequestId) {
      args.activeChecksRefreshRequestIdRef.current = null
    }
    if (args.mountedRef.current) {
      args.setRefreshingOwner((current) =>
        current?.requestId === refreshRequestId ? null : current
      )
    }
  }
}
