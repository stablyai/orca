import type { AppState } from '@/store/types'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  isRemoteExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import type { RoutedWakaTimeOpenProject } from './wakatime-host-routing'

function pathBasename(folderPath: string | undefined): string | undefined {
  if (!folderPath) {
    return undefined
  }
  const trimmed = folderPath.trim().replace(/[\\/]+$/g, '')
  if (!trimmed) {
    return undefined
  }
  const leaf = trimmed.split(/[\\/]/).findLast(Boolean)?.trim()
  return leaf || undefined
}

export type ResolvedWorkspaceContext = {
  project?: string
  projectFolder?: string
  branch?: string
  isRemote: boolean
  environmentId?: string
}

export function stripWorkspaceRoutingFields(
  ctx: ResolvedWorkspaceContext
): Omit<ResolvedWorkspaceContext, 'environmentId'> {
  const { environmentId: _environmentId, ...eventCtx } = ctx
  return eventCtx
}

export function resolveWorkspaceContext(
  state: AppState,
  worktreeId: string | null | undefined
): ResolvedWorkspaceContext {
  const rawTargetId = worktreeId ?? state.activeWorktreeId ?? state.activeWorkspaceKey
  if (!rawTargetId) {
    return { isRemote: false }
  }

  const physicalId = physicalWorkspaceOf(rawTargetId)
  const hostFromIdentity = isWorktreeHostIdentity(physicalId)
    ? getExecutionHostIdFromWorktreeHostIdentity(physicalId)
    : undefined
  const targetId = isWorktreeHostIdentity(physicalId)
    ? getWorktreeIdFromHostIdentity(physicalId)
    : physicalId

  const executionHostId = hostFromIdentity ?? getResolvedExecutionHostIdForWorktree(state, targetId)
  const parsedExecutionHost = executionHostId ? parseExecutionHostId(executionHostId) : null
  const environmentId =
    parsedExecutionHost?.kind === 'runtime' ? parsedExecutionHost.environmentId : undefined
  const parsedScope = parseWorkspaceKey(targetId)
  const resolvedWorktreeId = parsedScope?.type === 'worktree' ? parsedScope.worktreeId : targetId
  const resolvedFolderId = parsedScope?.type === 'folder' ? parsedScope.folderWorkspaceId : targetId

  const resolveRepoWorktree = (worktree: {
    repoId: string
    displayName: string
    path: string
    branch?: string
    hostId?: AppState['repos'][number]['executionHostId']
  }): ResolvedWorkspaceContext => {
    const targetHostId = executionHostId ?? worktree.hostId
    const repo =
      findRepoForHost(state.repos, worktree.repoId, { hostId: targetHostId }) ??
      state.repos.find((item) => item.id === worktree.repoId)
    const effectiveHostId = targetHostId ?? repo?.executionHostId
    const parsedEffectiveHost = effectiveHostId ? parseExecutionHostId(effectiveHostId) : null
    const resolvedEnvId =
      parsedEffectiveHost?.kind === 'runtime' ? parsedEffectiveHost.environmentId : environmentId
    const isRemote =
      (effectiveHostId ? isRemoteExecutionHostId(effectiveHostId) : false) || Boolean(resolvedEnvId)
    return {
      project: repo?.displayName || worktree.displayName || pathBasename(worktree.path),
      projectFolder: worktree.path,
      branch: worktree.branch || undefined,
      isRemote,
      environmentId: resolvedEnvId
    }
  }

  let fallbackWorktree: {
    repoId: string
    displayName: string
    path: string
    branch?: string
    hostId?: AppState['repos'][number]['executionHostId']
  } | null = null
  for (const worktrees of Object.values(selectWorktreesByRepo(state))) {
    for (const item of worktrees) {
      if (item.id !== resolvedWorktreeId) {
        continue
      }
      if (!executionHostId || (item.hostId ?? 'local') === executionHostId) {
        return resolveRepoWorktree(item)
      }
      fallbackWorktree ??= item
    }
  }
  if (fallbackWorktree) {
    return resolveRepoWorktree(fallbackWorktree)
  }

  let fallbackDetected: {
    repoId: string
    displayName: string
    path: string
    branch?: string
    hostId?: AppState['repos'][number]['executionHostId']
  } | null = null
  for (const result of Object.values(selectDetectedWorktreesByRepo(state) ?? {})) {
    for (const item of result.worktrees) {
      if (item.id !== resolvedWorktreeId) {
        continue
      }
      if (!executionHostId || (item.hostId ?? 'local') === executionHostId) {
        return resolveRepoWorktree(item)
      }
      fallbackDetected ??= item
    }
  }
  if (fallbackDetected) {
    return resolveRepoWorktree(fallbackDetected)
  }

  const folderWorkspaces = selectFolderWorkspaces(state)
  const matchesFolderId = (item: (typeof folderWorkspaces)[number]): boolean =>
    item.id === resolvedFolderId || item.id === targetId
  const folderWorkspace =
    (executionHostId
      ? folderWorkspaces.find(
          (item) => matchesFolderId(item) && (item.executionHostId ?? 'local') === executionHostId
        )
      : undefined) ?? folderWorkspaces.find(matchesFolderId)
  if (folderWorkspace) {
    const owningProject = folderWorkspace.projectId
      ? state.projects?.find((item) => item.id === folderWorkspace.projectId)
      : undefined
    const owningGroup = folderWorkspace.projectGroupId
      ? state.projectGroups?.find((item) => item.id === folderWorkspace.projectGroupId)
      : undefined
    const effectiveHostId = executionHostId ?? folderWorkspace.executionHostId
    const parsedEffectiveHost = effectiveHostId ? parseExecutionHostId(effectiveHostId) : null
    const resolvedEnvId =
      parsedEffectiveHost?.kind === 'runtime' ? parsedEffectiveHost.environmentId : environmentId
    const isRemote =
      (effectiveHostId ? isRemoteExecutionHostId(effectiveHostId) : false) || Boolean(resolvedEnvId)
    return {
      project:
        owningProject?.displayName ||
        folderWorkspace.name ||
        owningGroup?.name ||
        pathBasename(folderWorkspace.folderPath),
      projectFolder: folderWorkspace.folderPath,
      isRemote,
      environmentId: resolvedEnvId
    }
  }

  const parsedWorktree = splitWorktreeIdForFilesystem(resolvedWorktreeId)
  if (parsedWorktree) {
    const repo =
      findRepoForHost(state.repos, parsedWorktree.repoId, { hostId: executionHostId }) ??
      state.repos.find((item) => item.id === parsedWorktree.repoId)
    const effectiveHostId = executionHostId ?? repo?.executionHostId
    const parsedEffectiveHost = effectiveHostId ? parseExecutionHostId(effectiveHostId) : null
    const resolvedEnvId =
      parsedEffectiveHost?.kind === 'runtime' ? parsedEffectiveHost.environmentId : environmentId
    const projectFolder = parsedWorktree.worktreePath || repo?.path
    return {
      project: repo?.displayName || pathBasename(projectFolder),
      projectFolder,
      isRemote:
        (effectiveHostId ? isRemoteExecutionHostId(effectiveHostId) : false) ||
        Boolean(resolvedEnvId),
      environmentId: resolvedEnvId
    }
  }

  return {
    isRemote: Boolean(
      environmentId || (executionHostId && isRemoteExecutionHostId(executionHostId))
    ),
    environmentId
  }
}

export function resolveOpenProjects(state: AppState): RoutedWakaTimeOpenProject[] {
  const worktreeIds = new Set<string>()
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    if (tabs.length > 0) {
      worktreeIds.add(worktreeId)
    }
  }
  for (const file of state.openFiles) {
    if (file.worktreeId) {
      worktreeIds.add(file.worktreeId)
    }
  }
  if (state.activeWorktreeId) {
    worktreeIds.add(state.activeWorktreeId)
  }
  if (state.activeWorkspaceKey) {
    worktreeIds.add(state.activeWorkspaceKey)
  }

  const byFolder = new Map<string, RoutedWakaTimeOpenProject>()
  for (const worktreeId of worktreeIds) {
    const ctx = resolveWorkspaceContext(state, worktreeId)
    if (!ctx.projectFolder || !ctx.project) {
      continue
    }
    const key = `${ctx.environmentId ?? 'local'}::${ctx.projectFolder}`
    if (!byFolder.has(key)) {
      byFolder.set(key, {
        project: ctx.project,
        projectFolder: ctx.projectFolder,
        branch: ctx.branch,
        isRemote: ctx.isRemote,
        environmentId: ctx.environmentId
      })
    }
  }
  return [...byFolder.values()]
}
