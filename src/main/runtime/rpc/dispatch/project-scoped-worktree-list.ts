// `worktree.list` for a project-scoped pairing (project-scoped-call-admission.ts): only this host's
// checkouts of shared projects, paged after filtering so unshared rows never use up the page.
import type { RpcMethod } from '../core'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { DEFAULT_WORKTREE_LIST_LIMIT } from '../../workspaces/managed-workspace-operations'
import { resolveWorktreeHostRouting } from '../../workspaces/catalog/worktree-launch-host-repo'
import { buildWorktreeListingHostScope } from '../../workspaces/catalog/worktree-listing-host-scope'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'

type Row = Record<string, unknown>

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null

/** `worktree.list` rows of shared projects on this host only, its `limit` applied after filtering. */
export function sharedWorktreeRows(
  method: RpcMethod,
  runtime: OrcaRuntimeService,
  allowed: ReadonlySet<string>
): RpcMethod {
  return {
    ...method,
    handler: async (params, context) => {
      const row: Row = isRow(params) ? params : {}
      const limit = typeof row.limit === 'number' ? row.limit : DEFAULT_WORKTREE_LIST_LIMIT
      if (!Number.isInteger(limit) || limit <= 0) {
        throw new Error('invalid_limit')
      }
      const result = await method.handler({ ...row, limit: Number.MAX_SAFE_INTEGER }, context)
      if (!isRow(result) || !Array.isArray(result.worktrees)) {
        return result
      }
      const repos = runtime.requireStore().getRepos()
      const lookup = createRepoRowExecutionHostLookup(repos)
      const kept = result.worktrees.filter((row) => {
        if (
          !isRow(row) ||
          typeof row.id !== 'string' ||
          typeof row.repoId !== 'string' ||
          !allowed.has(row.repoId) ||
          getRepoIdFromWorktreeId(row.id) !== row.repoId
        ) {
          return false
        }
        const hostId = typeof row.hostId === 'string' ? row.hostId : undefined
        const routing = resolveWorktreeHostRouting(repos, { repoId: row.repoId, hostId }, lookup)
        return routing.kind === 'resolved' && routing.hostId === 'local'
      })
      const page = kept.slice(0, limit)
      return {
        ...result,
        worktrees: page,
        ...('totalCount' in result ? { totalCount: kept.length } : {}),
        ...('truncated' in result || page.length < kept.length
          ? { truncated: page.length < kept.length }
          : {}),
        // Only this host's rows are shared, so no other host is named.
        ...('hostScope' in result
          ? {
              hostScope: buildWorktreeListingHostScope({
                pageHostIds: page.map(() => 'local' as const),
                matchedHostIds: [],
                knownHostIds: ['local']
              })
            }
          : {})
      }
    }
  }
}
