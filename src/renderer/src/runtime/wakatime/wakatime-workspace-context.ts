import type { AppState } from '@/store/types'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { selectWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { isRemoteExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { RoutedWakaTimeOpenProject } from './wakatime-host-routing'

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
  const targetId = worktreeId ?? state.activeWorktreeId
  if (!targetId) {
    return { isRemote: false }
  }

  const executionHostId = getResolvedExecutionHostIdForWorktree(state, targetId)
  const environmentId = selectWorkspaceRuntimeEnvironmentId(state, targetId) ?? undefined
  const parsedScope = parseWorkspaceKey(targetId)
  const resolvedWorktreeId = parsedScope?.type === 'worktree' ? parsedScope.worktreeId : targetId
  const resolvedFolderId = parsedScope?.type === 'folder' ? parsedScope.folderWorkspaceId : targetId

  for (const worktrees of Object.values(selectWorktreesByRepo(state))) {
    const worktree = worktrees.find((item) => item.id === resolvedWorktreeId)
    if (worktree) {
      const repo = state.repos.find((item) => item.id === worktree.repoId)
      const isRemote =
        (executionHostId ? isRemoteExecutionHostId(executionHostId) : false) ||
        Boolean(environmentId) ||
        (worktree.hostId !== undefined && worktree.hostId !== 'local') ||
        (repo?.executionHostId !== undefined && repo.executionHostId !== 'local')
      return {
        project: repo?.displayName || worktree.displayName,
        projectFolder: worktree.path,
        branch: worktree.branch || undefined,
        isRemote,
        environmentId
      }
    }
  }

  const folderWorkspace = selectFolderWorkspaces(state).find(
    (item) => item.id === resolvedFolderId || item.id === targetId
  )
  if (folderWorkspace) {
    const isRemote =
      (executionHostId ? isRemoteExecutionHostId(executionHostId) : false) ||
      Boolean(environmentId) ||
      (folderWorkspace.executionHostId !== undefined && folderWorkspace.executionHostId !== 'local')
    return {
      project: folderWorkspace.name,
      projectFolder: folderWorkspace.folderPath,
      isRemote,
      environmentId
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
