import { useAppStore } from '@/store/index'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { normalizeAbsolutePath } from '../../../../../../shared/file-links/file-link-path-normalization'
import { resolveExactWorktreeRoute } from '@/lib/workspace/ownership/worktree-owner-route'
import {
  resolveWorktreeOperationRouteResult,
  type WorktreeOperationRoute,
  type WorktreeOperationRouteState
} from '@/lib/workspace/ownership/worktree-operation-route'
import { getFixedWorkspaceOperationRoute } from '@/lib/workspace/ownership/fixed-workspace-operation-route'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

export type WorktreeRootPathLink = {
  id: string
  path: string
  executionHostId: ExecutionHostId
}

type WorktreeRootRecord = Pick<
  Worktree,
  'id' | 'repoId' | 'path' | 'hostId' | 'runtimeOwnerEnvironmentId'
>
type WorktreeRootPathState = WorktreeOperationRouteState & {
  worktreesByRepo: Record<string, readonly WorktreeRootRecord[]>
}
type WorktreeRootPathIndex = Map<string, WorktreeRootRecord[]>

const EMPTY_WORKTREE_ROOT_PATH_INDEX: WorktreeRootPathIndex = new Map()
const worktreeRootPathIndexCache = new WeakMap<
  WorktreeRootPathState['worktreesByRepo'],
  WorktreeRootPathIndex
>()

function isPathSeparator(value: string): boolean {
  return value === '/' || value === '\\'
}

function isDriveRoot(value: string): boolean {
  return /^[A-Za-z]:[\\/]$/.test(value)
}

export function normalizeWorktreeRootPathForTerminalLink(path: string): string {
  const normalizedAbsolutePath = normalizeAbsolutePath(path)
  if (normalizedAbsolutePath) {
    return normalizedAbsolutePath.normalized
  }

  let end = path.length
  while (end > 1 && isPathSeparator(path[end - 1])) {
    const candidate = path.slice(0, end)
    if (candidate === '/' || isDriveRoot(candidate)) {
      break
    }
    end -= 1
  }
  return path.slice(0, end)
}

function getWorktreeRootPathComparisonKey(path: string): string {
  const normalizedAbsolutePath = normalizeAbsolutePath(path)
  if (normalizedAbsolutePath) {
    return normalizedAbsolutePath.comparisonKey
  }
  return normalizeWorktreeRootPathForTerminalLink(path)
}

function getWorktreeRootPathIndex(
  worktreesByRepo: WorktreeRootPathState['worktreesByRepo'] | undefined
): WorktreeRootPathIndex {
  if (!worktreesByRepo) {
    return EMPTY_WORKTREE_ROOT_PATH_INDEX
  }

  const cachedIndex = worktreeRootPathIndexCache.get(worktreesByRepo)
  if (cachedIndex) {
    return cachedIndex
  }

  const index: WorktreeRootPathIndex = new Map()
  for (const worktrees of Object.values(worktreesByRepo)) {
    for (const worktree of worktrees) {
      const comparisonKey = getWorktreeRootPathComparisonKey(worktree.path)
      const roots = index.get(comparisonKey) ?? []
      roots.push(worktree)
      index.set(comparisonKey, roots)
    }
  }

  worktreeRootPathIndexCache.set(worktreesByRepo, index)
  return index
}

function routeExecutionHostId(route: WorktreeOperationRoute): ExecutionHostId | null {
  return (
    route.executionHostId ??
    (route.runtimeEnvironmentId ? toRuntimeExecutionHostId(route.runtimeEnvironmentId) : null)
  )
}

export function terminalFileSourceHost(
  state: WorktreeOperationRouteState,
  context: (RuntimeFileOperationArgs & { sourceHostId?: ExecutionHostId }) | undefined
): ExecutionHostId | null {
  if (context?.sourceHostId) {
    return context.sourceHostId
  }
  const target = context?.target
  if (target?.kind === 'environment') {
    const sourceRoute = context?.worktreeId
      ? resolveWorktreeOperationRouteResult(state, context.worktreeId)
      : null
    // A paired host can proxy a separate SSH owner; keep that target's identity.
    if (
      sourceRoute?.kind === 'resolved' &&
      sourceRoute.route.runtimeEnvironmentId === target.environmentId &&
      sourceRoute.route.executionHostId
    ) {
      return sourceRoute.route.executionHostId
    }
    return toRuntimeExecutionHostId(target.environmentId)
  }
  if (context?.connectionId) {
    return toSshExecutionHostId(context.connectionId)
  }
  if (!context?.worktreeId) {
    return 'local'
  }
  const fixedRoute = getFixedWorkspaceOperationRoute(context.worktreeId, state)
  if (fixedRoute) {
    return routeExecutionHostId(fixedRoute)
  }
  // Missing connectionId can mean unknown owner; require resolved ownership before naming the source host.
  const sourceRoute = resolveWorktreeOperationRouteResult(state, context.worktreeId)
  return sourceRoute.kind === 'resolved' ? routeExecutionHostId(sourceRoute.route) : null
}

export function resolveKnownWorktreeRootPathLink(
  path: string,
  state: WorktreeRootPathState = useAppStore.getState(),
  fileContext?: RuntimeFileOperationArgs & { sourceHostId?: ExecutionHostId }
): WorktreeRootPathLink | null {
  const pathComparisonKey = getWorktreeRootPathComparisonKey(path)
  const roots = getWorktreeRootPathIndex(state.worktreesByRepo).get(pathComparisonKey)
  if (!roots) {
    return null
  }
  // Why: resolved only on an exact root hit; hover runs this for every candidate path.
  const sourceHost = terminalFileSourceHost(state, fileContext)
  if (!sourceHost) {
    return null
  }
  let match: WorktreeRootPathLink | null = null
  for (const root of roots) {
    const exact = resolveExactWorktreeRoute(state, root)
    const owner =
      exact.kind === 'missing' ? resolveWorktreeOperationRouteResult(state, root.id) : exact
    if (owner.kind !== 'resolved') {
      continue
    }
    const hostId = routeExecutionHostId(owner.route)
    if (!hostId || hostId !== sourceHost) {
      continue
    }
    if (match) {
      return null
    }
    match = { id: root.id, path: root.path, executionHostId: hostId }
  }
  return match
}
