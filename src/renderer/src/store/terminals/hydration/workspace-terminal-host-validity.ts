import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type { DetectedWorktreeListResult, Worktree } from '../../../../../shared/worktree/types'
import {
  currentWindowBotClaims,
  currentWindowWorkspaceRef,
  isSecondarySidebarWindow,
  isTabWindow,
  isWorkspaceOwnedByThisWindow,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { agentHomeHostId } from '../../../runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { AppState } from '../../types'
import { worktreeCatalogVersionKey } from '../../slices/worktrees/listing/worktree-catalog-version-state'
import {
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from '../../slices/worktrees/listing/worktree-host-ownership'

export type HydratedWorkspaceHostValidityContext = {
  readonly repos: readonly Repo[]
  readonly catalogWorktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
  readonly hydratedWorktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
  readonly hydratedDetectedWorktreesByRepo: Readonly<
    Record<string, DetectedWorktreeListResult | undefined>
  >
  readonly worktreeCatalogAuthorityByRepoHost: AppState['worktreeCatalogAuthorityByRepoHost']
  readonly hydratedFolderWorkspaces: readonly FolderWorkspace[]
  readonly validWorktreeIds: ReadonlySet<string>
  readonly persistedWorktreeIds: ReadonlySet<string>
  readonly runtimeHostIdByWorkspaceSessionKey?: Readonly<Record<string, ExecutionHostId>>
}

/**
 * Check whether `(worktreeId, hostId)` is valid for selection on `hostId` specifically.
 * Bare `validWorktreeIds` merges rows and placeholders across hosts, so a paired twin or
 * placeholder can mask a removed local worktree unless host rows and scan authority are checked.
 */
export function isHydratedWorkspaceValidForHost(
  worktreeId: string,
  hostId: ExecutionHostId,
  context: HydratedWorkspaceHostValidityContext
): boolean {
  if (!context.validWorktreeIds.has(worktreeId)) {
    return false
  }
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return hostId === LOCAL_EXECUTION_HOST_ID
  }
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    if (
      context.hydratedFolderWorkspaces.some(
        (workspace) =>
          workspace.id === scope.folderWorkspaceId && getRepoExecutionHostId(workspace) === hostId
      )
    ) {
      return true
    }
    if (hostId !== LOCAL_EXECUTION_HOST_ID) {
      return true
    }
    return !context.hydratedFolderWorkspaces.some(
      (workspace) => workspace.id === scope.folderWorkspaceId
    )
  }

  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const matchOptions = worktreeHostMatchOptions({ repos: context.repos }, repoId, hostId)
  const hydratedRowsForHost = (context.hydratedWorktreesByRepo[repoId] ?? []).filter((worktree) =>
    worktreeMatchesHost(worktree, hostId, matchOptions)
  )
  if (hydratedRowsForHost.some((worktree) => worktree.id === worktreeId)) {
    return true
  }

  // Decide absence only from real pre-placeholder catalog rows and scan authority for `hostId`.
  const catalogRowsForHost = (context.catalogWorktreesByRepo[repoId] ?? []).filter((worktree) =>
    worktreeMatchesHost(worktree, hostId, matchOptions)
  )
  const detected = context.hydratedDetectedWorktreesByRepo[repoId]
  const detectedRowsForHost = (detected?.worktrees ?? []).filter((worktree) =>
    worktreeMatchesHost(worktree, hostId, matchOptions)
  )
  const hasExplicitHostAuthority = Boolean(
    context.worktreeCatalogAuthorityByRepoHost[worktreeCatalogVersionKey(repoId, hostId)]
  )
  const hasAnyHostAuthority = Object.keys(context.worktreeCatalogAuthorityByRepoHost).some((key) =>
    key.startsWith(`${repoId}\0`)
  )
  const hasRepoForHost = context.repos.some(
    (repo) => repo.id === repoId && getRepoExecutionHostId(repo) === hostId
  )
  const detectedAppliesToHost =
    detected !== undefined &&
    (hasExplicitHostAuthority ||
      detectedRowsForHost.length > 0 ||
      (detected.worktrees.length === 0 && !hasAnyHostAuthority))
  const authoritativeForHost =
    hasExplicitHostAuthority || (detected?.authoritative === true && detectedAppliesToHost)
  const inconclusiveForHost =
    !hasExplicitHostAuthority && detected?.authoritative === false && detectedAppliesToHost
  const loadedForHost = catalogRowsForHost.length > 0 && !inconclusiveForHost
  if (authoritativeForHost || loadedForHost) {
    return false
  }

  const hasRuntimeSessionForHost =
    context.runtimeHostIdByWorkspaceSessionKey?.[worktreeId] === hostId ||
    context.runtimeHostIdByWorkspaceSessionKey?.[worktreeWorkspaceKey(worktreeId)] === hostId
  return (
    hasRuntimeSessionForHost ||
    ((hasRepoForHost || parseExecutionHostId(hostId)?.kind === 'runtime') &&
      context.persistedWorktreeIds.has(worktreeId))
  )
}

export function resolveHydratedActiveWorkspace(params: {
  readonly normalizedSessionActiveWorktreeId: string | null
  readonly sessionExecutionHostId: ExecutionHostId | null | undefined
  readonly fallbackActiveWorktreeId: string | null
  readonly hostValidity: HydratedWorkspaceHostValidityContext
}): {
  readonly activeWorktreeId: string | null
  readonly executionHostId: ExecutionHostId | null
} {
  const {
    normalizedSessionActiveWorktreeId,
    sessionExecutionHostId,
    fallbackActiveWorktreeId,
    hostValidity
  } = params
  const claimed = currentWindowWorkspaceRef()
  // A shared agent's Home restores on its live share's host, healing a save from an ended share.
  const resolveSessionHostId = (worktreeId: string | null): ExecutionHostId | null => {
    if (!worktreeId) {
      return null
    }
    const host =
      agentHomeHostId(worktreeId, {
        current: sessionExecutionHostId,
        rows: hostValidity.hydratedFolderWorkspaces
      }) ?? sessionExecutionHostId
    if (host) {
      return host
    }
    const scope = parseWorkspaceKey(worktreeId)
    return scope?.type === 'folder' &&
      !hostValidity.hydratedFolderWorkspaces.some((w) => w.id === scope.folderWorkspaceId)
      ? (hostValidity.runtimeHostIdByWorkspaceSessionKey?.[worktreeId] ?? null)
      : null
  }

  if (isTabWindow()) {
    // Keep tab windows tied to their group claim; never inherit main's active workspace.
    return claimed && hostValidity.validWorktreeIds.has(claimed.workspaceKey)
      ? { activeWorktreeId: claimed.workspaceKey, executionHostId: claimed.hostId }
      : { activeWorktreeId: null, executionHostId: null }
  }
  if (isSecondarySidebarWindow()) {
    const sessionHostId = resolveSessionHostId(normalizedSessionActiveWorktreeId)
    const sessionTarget = normalizedSessionActiveWorktreeId
      ? workspaceRefForRenderer(normalizedSessionActiveWorktreeId, sessionHostId)
      : null
    if (
      sessionTarget &&
      isWorkspaceOwnedByThisWindow(normalizedSessionActiveWorktreeId!, sessionHostId) &&
      isHydratedWorkspaceValidForHost(
        normalizedSessionActiveWorktreeId!,
        sessionTarget.hostId,
        hostValidity
      )
    ) {
      return {
        activeWorktreeId: normalizedSessionActiveWorktreeId,
        executionHostId: sessionTarget.hostId
      }
    }
    // Fall back to the primary workspace claim or first valid claimed bot home.
    if (
      claimed &&
      isHydratedWorkspaceValidForHost(claimed.workspaceKey, claimed.hostId, hostValidity)
    ) {
      return { activeWorktreeId: claimed.workspaceKey, executionHostId: claimed.hostId }
    }
    for (const botClaim of currentWindowBotClaims()) {
      if (
        isHydratedWorkspaceValidForHost(botClaim.homeWorkspaceKey, botClaim.hostId, hostValidity)
      ) {
        return { activeWorktreeId: botClaim.homeWorkspaceKey, executionHostId: botClaim.hostId }
      }
    }
    return { activeWorktreeId: null, executionHostId: null }
  }
  if (
    normalizedSessionActiveWorktreeId &&
    hostValidity.validWorktreeIds.has(normalizedSessionActiveWorktreeId)
  ) {
    return {
      activeWorktreeId: normalizedSessionActiveWorktreeId,
      executionHostId: resolveSessionHostId(normalizedSessionActiveWorktreeId)
    }
  }
  // An empty workspace is valid; fall back from active repo to avoid a blank landing screen.
  return {
    activeWorktreeId: fallbackActiveWorktreeId,
    executionHostId: resolveSessionHostId(fallbackActiveWorktreeId)
  }
}
