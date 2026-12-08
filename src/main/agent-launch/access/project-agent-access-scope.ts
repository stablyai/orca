import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import {
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'

export type AgentAccessScopeStore = {
  getRepos(): readonly Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>[]
  getProjects?: () => readonly Pick<Project, 'id' | 'sourceRepoIds' | 'members'>[]
  getWorktreeMeta: (id: string) => { projectId?: string } | null | undefined
  getWorktreeLineage?: (id: string) => { parentWorktreeId: string } | null | undefined
  getWorkspaceLineage?: (
    key: WorkspaceKey
  ) => { parentWorkspaceKey: WorkspaceKey } | null | undefined
  getFolderWorkspace?: (id: string) => { folderPath: string; projectId?: string } | null | undefined
}

function contains(root: string, path: string): boolean {
  const tail = relative(root, path)
  return tail === '' || (tail !== '..' && !tail.startsWith(`..${sep}`) && !isAbsolute(tail))
}

export async function projectAgentAccessScope(
  store: AgentAccessScopeStore,
  workspaceId: string,
  cwd: string
): Promise<{ projectIds: string[]; ancestorProjectScopes: string[][] }> {
  const repos = await Promise.all(
    store
      .getRepos()
      .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
      .map(async (repo) => ({ id: repo.id, root: await realpath(repo.path).catch(() => null) }))
  )
  const projects = await Promise.all(
    (store.getProjects?.() ?? []).map(async (project) => ({
      ...project,
      roots: await Promise.all(
        (project.members ?? [])
          .filter(
            (member) =>
              member.sourcePath && (!member.sourceHostId || member.sourceHostId === 'local')
          )
          .map((member) => realpath(member.sourcePath!).catch(() => null))
      )
    }))
  )
  const projectsAt = (path: string, repoId?: string, projectId?: string): string[] => {
    const repoIds = new Set(
      repos.filter((repo) => repo.root && contains(repo.root, path)).map((repo) => repo.id)
    )
    if (repoId) {
      repoIds.add(repoId)
    }
    const ids = new Set(projectId ? [projectId] : [])
    for (const project of projects) {
      if (
        project.sourceRepoIds.some((id) => repoIds.has(id)) ||
        project.members?.some((member) => member.repoId && repoIds.has(member.repoId)) ||
        project.roots.some((root) => root && contains(root, path))
      ) {
        ids.add(project.id)
      }
    }
    return [...ids]
  }
  const canonicalCwd = await realpath(cwd)
  const selected = physicalWorkspaceOf(
    normalizeWorkspaceSessionKeyToWorkspaceId(
      workspaceId.startsWith('id:') ? workspaceId.slice(3) : workspaceId
    )
  )
  const levels: string[][] = []
  const seen = new Set<string>()
  let cursor: string | null = selected === FLOATING_TERMINAL_WORKTREE_ID ? null : selected || null
  while (cursor) {
    if (seen.has(cursor)) {
      throw new Error('Agent access: workspace ancestry is inconsistent.')
    }
    seen.add(cursor)
    const key = parseWorkspaceKey(cursor)
    const worktree = splitWorktreeIdForFilesystem(cursor)
    if (worktree) {
      const root = await realpath(worktree.worktreePath)
      if (cursor === selected && !contains(root, canonicalCwd)) {
        throw new Error('Agent access: launch directory is outside the selected workspace.')
      }
      levels.push(
        projectsAt(
          cursor === selected ? canonicalCwd : root,
          worktree.repoId,
          store.getWorktreeMeta(cursor)?.projectId
        )
      )
    } else if (key?.type === 'folder') {
      const folder = store.getFolderWorkspace?.(key.folderWorkspaceId)
      if (!folder) {
        throw new Error('Agent access: workspace ownership could not be verified.')
      }
      const root = await realpath(folder.folderPath)
      if (cursor === selected && !contains(root, canonicalCwd)) {
        throw new Error('Agent access: launch directory is outside the selected workspace.')
      }
      levels.push(
        projectsAt(cursor === selected ? canonicalCwd : root, undefined, folder.projectId)
      )
    } else {
      throw new Error('Agent access: workspace ownership could not be verified.')
    }
    const parent = store.getWorkspaceLineage?.(
      key?.type === 'folder' ? `folder:${key.folderWorkspaceId}` : worktreeWorkspaceKey(cursor)
    )
    const parsed = parent && parseWorkspaceKey(parent.parentWorkspaceKey)
    cursor =
      parsed?.type === 'worktree'
        ? parsed.worktreeId
        : parsed?.type === 'folder'
          ? `folder:${parsed.folderWorkspaceId}`
          : (store.getWorktreeLineage?.(cursor)?.parentWorktreeId ?? null)
  }
  if (levels.length === 0) {
    levels.push(projectsAt(canonicalCwd))
  }
  const scopes = levels.map((_, index) => [...new Set(levels.slice(index).flat())])
  return { projectIds: scopes[0], ancestorProjectScopes: scopes.slice(1) }
}
