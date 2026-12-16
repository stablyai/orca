import type {
  AgentModelCatalogProjectEnvironment,
  AgentModelCatalogProjectScope
} from '../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { isAllowedProjectSecretEnvName } from '../../credentials/project-secrets/project-runtime-secret-env'
import { isValidEnvironmentVariableName } from '../../../shared/shell/launch/environment-overlay'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  resolveProjectRuntimeContext,
  type ProjectRuntimeContextStore
} from './project-runtime-context-resolver'

export type ProjectCatalogEnvironmentStore = {
  getRepo?: ProjectRuntimeContextStore['getRepo']
  getProjects?: ProjectRuntimeContextStore['getProjects']
  getProjectHostSetups?: ProjectRuntimeContextStore['getProjectHostSetups']
  getFolderWorkspace?: (
    id: string
  ) =>
    | { id?: string; projectId?: string; projectGroupId?: string; folderPath?: string }
    | null
    | undefined
  getFolderWorkspaces?: () =>
    | readonly { id?: string; projectId?: string; projectGroupId?: string; folderPath?: string }[]
    | undefined
  getRepos?: () => readonly { id?: string; path?: string }[] | undefined
}

type ResolvedProjectCatalogStore = ProjectCatalogEnvironmentStore &
  Pick<ProjectRuntimeContextStore, 'getProjects' | 'getProjectHostSetups'>

function samePath(left: string, right: string): boolean {
  const normalize = (value: string): string =>
    value.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  return normalize(left) === normalize(right)
}

function projectIdForRepo(
  store: ResolvedProjectCatalogStore,
  repoId: string,
  executionHostId: string | undefined
): string | undefined {
  const setups = store.getProjectHostSetups().filter((setup) => setup.repoId === repoId)
  const byHost = executionHostId
    ? setups.find(
        (setup) => setup.hostId === executionHostId || setup.executionHostId === executionHostId
      )
    : undefined
  const setup = byHost ?? setups[0]
  if (setup?.projectId) {
    return setup.projectId
  }
  return store
    .getProjects()
    .find(
      (project) =>
        project.members?.some((member) => member.repoId === repoId) ||
        project.sourceRepoIds.includes(repoId)
    )?.id
}

function folderWorkspaceForId(store: ResolvedProjectCatalogStore, folderId: string) {
  return (
    store.getFolderWorkspace?.(folderId) ??
    store.getFolderWorkspaces?.()?.find((workspace) => workspace.id === folderId)
  )
}

function projectIdForWorkspaceId(
  store: ResolvedProjectCatalogStore,
  workspaceId: string,
  executionHostId: string | undefined
): string | undefined {
  const raw = workspaceId.startsWith('id:') ? workspaceId.slice('id:'.length) : workspaceId
  const scope = parseWorkspaceKey(raw)
  if (scope?.type === 'folder') {
    const folder = folderWorkspaceForId(store, scope.folderWorkspaceId)
    if (folder?.projectId) {
      return folder.projectId
    }
    if (
      folder?.projectGroupId &&
      store.getProjects().some((project) => project.id === folder.projectGroupId)
    ) {
      return folder.projectGroupId
    }
    const folderRepoId = `folder-workspace:${folder?.projectGroupId ?? ''}`
    if (folder?.projectGroupId) {
      return projectIdForRepo(store, folderRepoId, executionHostId)
    }
    return undefined
  }
  const directFolder = store.getFolderWorkspace?.(raw)
  if (directFolder?.projectId) {
    return directFolder.projectId
  }
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : raw
  return projectIdForRepo(store, getRepoIdFromWorktreeId(worktreeId), executionHostId)
}

function projectIdForWorkspacePath(
  store: ResolvedProjectCatalogStore,
  workspacePath: string,
  executionHostId: string | undefined
): string | undefined {
  const folder = store
    .getFolderWorkspaces?.()
    ?.find((workspace) => workspace.folderPath && samePath(workspace.folderPath, workspacePath))
  if (folder?.projectId) {
    return folder.projectId
  }
  if (
    folder?.projectGroupId &&
    store.getProjects().some((project) => project.id === folder.projectGroupId)
  ) {
    return folder.projectGroupId
  }
  const repo = store
    .getRepos?.()
    ?.find((candidate) => candidate.path && samePath(candidate.path, workspacePath))
  if (repo?.id) {
    return projectIdForRepo(store, repo.id, executionHostId)
  }
  return store.getProjectHostSetups().find((setup) => samePath(setup.path, workspacePath))
    ?.projectId
}

function catalogProjectIdForScope(
  store: ResolvedProjectCatalogStore,
  scope: AgentModelCatalogProjectScope
): string | undefined {
  if (scope.projectId) {
    return scope.projectId
  }
  if (scope.workspaceId) {
    const fromWorkspace = projectIdForWorkspaceId(store, scope.workspaceId, scope.executionHostId)
    if (fromWorkspace) {
      return fromWorkspace
    }
  }
  if (scope.workspacePath) {
    return projectIdForWorkspacePath(store, scope.workspacePath, scope.executionHostId)
  }
  return undefined
}

function catalogRepoIdForScope(scope: AgentModelCatalogProjectScope): string | undefined {
  if (!scope.workspaceId) {
    return undefined
  }
  const raw = scope.workspaceId.startsWith('id:')
    ? scope.workspaceId.slice('id:'.length)
    : scope.workspaceId
  const parsed = parseWorkspaceKey(raw)
  if (parsed?.type === 'folder') {
    return undefined
  }
  return getRepoIdFromWorktreeId(parsed?.type === 'worktree' ? parsed.worktreeId : raw)
}

/** Resolve the selected project's env defaults for model discovery and its cache identity. */
export async function resolveProjectCatalogEnvironment(
  store: ProjectCatalogEnvironmentStore | null | undefined,
  scope: AgentModelCatalogProjectScope
): Promise<AgentModelCatalogProjectEnvironment> {
  let projectId: string | undefined
  try {
    if (
      !store ||
      typeof store.getProjects !== 'function' ||
      typeof store.getProjectHostSetups !== 'function'
    ) {
      return { env: {} }
    }

    const getRepo = typeof store.getRepo === 'function' ? store.getRepo.bind(store) : undefined
    const getProjects = store.getProjects.bind(store)
    const getProjectHostSetups = store.getProjectHostSetups.bind(store)
    const catalogStore: ResolvedProjectCatalogStore = {
      ...(getRepo ? { getRepo } : {}),
      getProjects,
      getProjectHostSetups,
      ...(typeof store.getFolderWorkspace === 'function'
        ? { getFolderWorkspace: store.getFolderWorkspace.bind(store) }
        : {}),
      ...(typeof store.getFolderWorkspaces === 'function'
        ? { getFolderWorkspaces: store.getFolderWorkspaces.bind(store) }
        : {}),
      ...(typeof store.getRepos === 'function' ? { getRepos: store.getRepos.bind(store) } : {})
    }
    projectId = catalogProjectIdForScope(catalogStore, scope)
    const repoId = projectId ? undefined : catalogRepoIdForScope(scope)
    if (!projectId && !repoId) {
      return { env: {} }
    }
    const context = await resolveProjectRuntimeContext({
      store: {
        getRepo: getRepo ?? (() => undefined),
        getProjects,
        getProjectHostSetups
      },
      ...(projectId ? { projectId } : { repoId }),
      principal: { kind: 'user-terminal' },
      stage: 'runtime',
      timeoutMs: 3_500
    })
    const resolvedProjectId = context.project?.id ?? projectId
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(context.env)) {
      if (isValidEnvironmentVariableName(key) && isAllowedProjectSecretEnvName(key)) {
        env[key] = value
      }
    }
    return {
      ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
      env
    }
  } catch {
    return {
      ...(projectId ? { projectId } : {}),
      env: {}
    }
  }
}
