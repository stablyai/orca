import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import {
  parseWorkspaceKey,
  normalizeWorkspaceSessionKeyToWorkspaceId,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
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

// A stale registration can be ignored. An unreadable alias might still own the launch directory.
async function registeredRoot(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

async function contains(root: string | null, path: string): Promise<boolean> {
  if (root === null) {
    return false
  }
  const tail = relative(root, path)
  if (tail === '..' || tail.startsWith(`..${sep}`) || isAbsolute(tail)) {
    return false
  }
  if (sep !== '\\') {
    return true
  }
  // Windows relative() folds case even inside a directory with case-sensitive siblings.
  let ancestor = path
  for (const _segment of tail.split(sep).filter(Boolean)) {
    ancestor = dirname(ancestor)
  }
  if (ancestor === root) {
    return true
  }
  const [parent, candidate] = await Promise.all([
    stat(root, { bigint: true }),
    stat(ancestor, { bigint: true })
  ])
  if (
    !parent.isDirectory() ||
    !candidate.isDirectory() ||
    parent.ino === 0n ||
    candidate.ino === 0n
  ) {
    throw new Error('Agent access: canonical directory identity could not be verified.')
  }
  return parent.dev === candidate.dev && parent.ino === candidate.ino
}

export async function projectAgentAccessScope(
  store: AgentAccessScopeStore,
  workspaceId: string,
  cwd: string,
  relevantProjectIds?: ReadonlySet<string>
): Promise<{ projectIds: string[]; ancestorProjectScopes: string[][] }> {
  const catalog = (store.getProjects?.() ?? []).filter(
    (project) => !relevantProjectIds || relevantProjectIds.has(project.id)
  )
  const relevantRepoIds = new Set(
    catalog.flatMap((project) => [
      ...project.sourceRepoIds,
      ...(project.members ?? []).flatMap((member) => (member.repoId ? [member.repoId] : []))
    ])
  )
  const repos = await Promise.all(
    store
      .getRepos()
      .filter(
        (repo) =>
          getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
          (!relevantProjectIds || relevantRepoIds.has(repo.id))
      )
      .map(async (repo) => ({ id: repo.id, root: await registeredRoot(repo.path) }))
  )
  const projects = await Promise.all(
    catalog.map(async (project) => ({
      ...project,
      roots: await Promise.all(
        (project.members ?? [])
          .filter(
            (member) =>
              member.sourcePath && (!member.sourceHostId || member.sourceHostId === 'local')
          )
          .map((member) => registeredRoot(member.sourcePath!))
      )
    }))
  )
  const projectsAt = async (
    path: string,
    repoId?: string,
    projectId?: string
  ): Promise<string[]> => {
    const matches = await Promise.all(
      repos.map(async (repo) => ((await contains(repo.root, path)) ? repo.id : null))
    )
    const repoIds = new Set(matches.filter((id): id is string => id !== null))
    if (repoId) {
      repoIds.add(repoId)
    }
    const ids = new Set(projectId ? [projectId] : [])
    for (const project of projects) {
      if (
        project.sourceRepoIds.some((id) => repoIds.has(id)) ||
        project.members?.some((member) => member.repoId && repoIds.has(member.repoId)) ||
        (await Promise.all(project.roots.map((root) => contains(root, path)))).some(Boolean)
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
      if (cursor === selected && !(await contains(root, canonicalCwd))) {
        throw new Error('Agent access: launch directory is outside the selected workspace.')
      }
      levels.push(
        await projectsAt(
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
      if (cursor === selected && !(await contains(root, canonicalCwd))) {
        throw new Error('Agent access: launch directory is outside the selected workspace.')
      }
      levels.push(
        await projectsAt(cursor === selected ? canonicalCwd : root, undefined, folder.projectId)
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
    levels.push(await projectsAt(canonicalCwd))
  }
  const scopes = levels.map((_, index) => [...new Set(levels.slice(index).flat())])
  return { projectIds: scopes[0], ancestorProjectScopes: scopes.slice(1) }
}
