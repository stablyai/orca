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
): Promise<string[]> {
  const projectIds = new Set<string>()
  const repoIds = new Set<string>()
  const seen = new Set<string>()
  const canonicalCwd = await realpath(cwd)
  let cursor: string | null = workspaceId || null
  while (cursor) {
    if (seen.has(cursor)) {
      throw new Error('Agent access: workspace ancestry is inconsistent.')
    }
    seen.add(cursor)
    const key = parseWorkspaceKey(cursor)
    const worktree = splitWorktreeIdForFilesystem(cursor)
    if (worktree) {
      if (
        cursor === workspaceId &&
        !contains(await realpath(worktree.worktreePath), canonicalCwd)
      ) {
        throw new Error('Agent access: launch directory is outside the selected workspace.')
      }
      repoIds.add(worktree.repoId)
      const projectId = store.getWorktreeMeta(cursor)?.projectId
      if (projectId) {
        projectIds.add(projectId)
      }
    } else if (key?.type === 'folder') {
      const folder = store.getFolderWorkspace?.(key.folderWorkspaceId)
      if (!folder) {
        throw new Error('Agent access: workspace ownership could not be verified.')
      }
      if (cursor === workspaceId && !contains(await realpath(folder.folderPath), canonicalCwd)) {
        throw new Error('Agent access: launch directory is outside the selected workspace.')
      }
      if (folder.projectId) {
        projectIds.add(folder.projectId)
      }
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
  await Promise.all(
    store.getRepos().map(async (repo) => {
      if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
        return
      }
      const root = await realpath(repo.path).catch(() => null)
      if (root && contains(root, canonicalCwd)) {
        repoIds.add(repo.id)
      }
    })
  )
  for (const project of store.getProjects?.() ?? []) {
    if (
      project.sourceRepoIds.some((id) => repoIds.has(id)) ||
      project.members?.some((member) => member.repoId && repoIds.has(member.repoId))
    ) {
      projectIds.add(project.id)
      continue
    }
    const directMembers =
      project.members?.filter(
        (member) => member.sourcePath && (!member.sourceHostId || member.sourceHostId === 'local')
      ) ?? []
    const roots = await Promise.all(
      directMembers.map((member) => realpath(member.sourcePath!).catch(() => null))
    )
    if (roots.some((root) => root && contains(root, canonicalCwd))) {
      projectIds.add(project.id)
    }
  }
  return [...projectIds]
}
