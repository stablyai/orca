import path from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { Stage1WindowClaim } from '../../shared/window-ownership/window-claims'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type {
  RuntimeRepoList,
  RuntimeWorktreeListResult,
  RuntimeWorktreeRecord
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { getOptionalStringFlag } from '../arguments/flags'
import { resolveHostFlagTarget } from '../hosts/execution-host-flag'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeWorktreeSelectorForCaller } from '../workspace-selection/workspace-selector'
import {
  matchRepos,
  matchWorktrees,
  maybeResolveLocalPath,
  stripBranchPrefix,
  throwAmbiguousRepos,
  throwAmbiguousWorktrees,
  toProjectClaim,
  toWorkspaceClaim
} from './open-target-matchers'

function labelOfWorktree(wt: RuntimeWorktreeRecord): string {
  return wt.displayName || stripBranchPrefix(wt.branch) || wt.id
}

async function tryResolveWorktreeShow(
  client: RuntimeClient,
  selector: string,
  cwd: string,
  hostFilter: ExecutionHostId | null
): Promise<RuntimeWorktreeRecord | null> {
  try {
    const normalized = await normalizeWorktreeSelectorForCaller(selector, cwd, client)
    const shown = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
      worktree: normalized,
      matchFolderWorkspaces: true
    })
    const wt = shown.result.worktree
    if (wt.isArchived) {
      return null
    }
    const hostId = normalizeExecutionHostId(wt.hostId) ?? LOCAL_EXECUTION_HOST_ID
    return hostFilter && hostId !== hostFilter ? null : wt
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'selector_not_found') {
      return null
    }
    throw error
  }
}

export async function resolveOpenNewWindowClaim(params: {
  readonly flags: Map<string, string | boolean>
  readonly client: RuntimeClient
  readonly cwd: string
}): Promise<{ readonly claim: Stage1WindowClaim; readonly label: string }> {
  const { flags, client, cwd } = params
  const explicitProject = getOptionalStringFlag(flags, 'project')
  const explicitWorktree = getOptionalStringFlag(flags, 'worktree')
  const positionalTarget = getOptionalStringFlag(flags, 'target')
  const hostTarget = await resolveHostFlagTarget(flags, client)
  const hostFilter: ExecutionHostId | null = hostTarget?.id ?? null

  if (explicitProject && explicitWorktree) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass either --project or --worktree, not both.'
    )
  }
  if (positionalTarget && (explicitProject || explicitWorktree)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass a positional <project|workspace> or --project/--worktree, not both.'
    )
  }

  if (explicitProject) {
    const { repos } = (await client.call<RuntimeRepoList>('repo.list')).result
    const matched = matchRepos(repos, explicitProject, cwd, hostFilter)
    if (matched.length === 0) {
      throw new RuntimeClientError('selector_not_found', `Project not found: ${explicitProject}`)
    }
    if (matched.length > 1) {
      throwAmbiguousRepos(explicitProject, matched)
    }
    return { claim: toProjectClaim(matched[0]), label: matched[0].displayName }
  }

  if (explicitWorktree) {
    const shown = await tryResolveWorktreeShow(client, explicitWorktree, cwd, hostFilter)
    if (shown) {
      return { claim: toWorkspaceClaim(shown), label: labelOfWorktree(shown) }
    }
    const { worktrees } = (await client.call<RuntimeWorktreeListResult>('worktree.list')).result
    const matched = matchWorktrees(worktrees, explicitWorktree, cwd, hostFilter)
    if (matched.length === 0) {
      throw new RuntimeClientError('selector_not_found', `Workspace not found: ${explicitWorktree}`)
    }
    if (matched.length > 1) {
      throwAmbiguousWorktrees(explicitWorktree, matched)
    }
    return { claim: toWorkspaceClaim(matched[0]), label: labelOfWorktree(matched[0]) }
  }

  if (!positionalTarget) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass a project or workspace to open in a new window. Usage: orca open --new-window <project|workspace>'
    )
  }

  const isExplicitWorkspaceSelector =
    positionalTarget === 'current' ||
    positionalTarget === 'active' ||
    positionalTarget.startsWith('branch:') ||
    parseWorkspaceKey(positionalTarget)?.type === 'folder'

  if (isExplicitWorkspaceSelector) {
    const shown = await tryResolveWorktreeShow(client, positionalTarget, cwd, hostFilter)
    if (shown) {
      return { claim: toWorkspaceClaim(shown), label: labelOfWorktree(shown) }
    }
    const { worktrees } = (await client.call<RuntimeWorktreeListResult>('worktree.list')).result
    const matched = matchWorktrees(worktrees, positionalTarget, cwd, hostFilter)
    if (matched.length === 1) {
      return { claim: toWorkspaceClaim(matched[0]), label: labelOfWorktree(matched[0]) }
    }
    if (matched.length > 1) {
      throwAmbiguousWorktrees(positionalTarget, matched)
    }
    throw new RuntimeClientError('selector_not_found', `Workspace not found: ${positionalTarget}`)
  }

  const [{ result: repoList }, { result: worktreeList }] = await Promise.all([
    client.call<RuntimeRepoList>('repo.list'),
    client.call<RuntimeWorktreeListResult>('worktree.list')
  ])
  const matchedRepos = matchRepos(repoList.repos, positionalTarget, cwd, hostFilter)
  const matchedWorktrees = matchWorktrees(worktreeList.worktrees, positionalTarget, cwd, hostFilter)
  const nonMainWorktrees = matchedWorktrees.filter((wt) => !wt.isMainWorktree)

  if (nonMainWorktrees.length === 1 && matchedRepos.length === 0) {
    return {
      claim: toWorkspaceClaim(nonMainWorktrees[0]),
      label: labelOfWorktree(nonMainWorktrees[0])
    }
  }
  if (matchedRepos.length === 1 && nonMainWorktrees.length === 0) {
    return { claim: toProjectClaim(matchedRepos[0]), label: matchedRepos[0].displayName }
  }
  if (matchedRepos.length > 1) {
    throwAmbiguousRepos(positionalTarget, matchedRepos)
  }
  if (matchedWorktrees.length === 1 && matchedRepos.length === 0) {
    return {
      claim: toWorkspaceClaim(matchedWorktrees[0]),
      label: labelOfWorktree(matchedWorktrees[0])
    }
  }
  if (matchedWorktrees.length > 1) {
    throwAmbiguousWorktrees(positionalTarget, matchedWorktrees)
  }
  if (matchedRepos.length === 1 && nonMainWorktrees.length > 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Ambiguous target "${positionalTarget}": matches both a project and a workspace. Pass --project or --worktree.`
    )
  }

  const folderFallback = await tryResolveWorktreeShow(
    client,
    maybeResolveLocalPath(positionalTarget, cwd)
      ? `path:${path.resolve(cwd, positionalTarget)}`
      : `name:${positionalTarget}`,
    cwd,
    hostFilter
  )
  if (folderFallback) {
    return {
      claim: toWorkspaceClaim(folderFallback),
      label: folderFallback.displayName || folderFallback.id
    }
  }

  throw new RuntimeClientError(
    'selector_not_found',
    `No project or workspace matched "${positionalTarget}".`
  )
}
