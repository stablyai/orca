import { useMemo } from 'react'
import type {
  AiMemoryBootstrapSnapshot,
  AiMemoryLinkedRepoView,
  AiMemoryRemoteProject
} from '../../../../../shared/ai-memory/ai-memory-types'
import { getFolderSourceRepos } from '../../../../../shared/folder-workspaces/folder-workspace-source-repos'
import { findIndexedProjectGroupOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { useAppStore } from '@/store'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getAttachedWorktreesForFolderWorkspace } from '../folder-workspaces/folder-workspace-attached-worktrees'

export type RightSidebarMemoryProjectOption = {
  key: string
  workspace: string
  project: string
  label: string
  repoName?: string
  pageCount?: number
  inActiveWorkspace: boolean
}

export type WorkspaceMemoryRepoScope = {
  isMultiRoot: boolean
  primaryRepoId: string | null
  primaryRepoPath: string | null
  repoIds: Set<string>
  repoPaths: Set<string>
  groupIds: Set<string>
}

const WINDOWS_PATH_RE = /^(?:[a-zA-Z]:[\\/]|\\\\)/

export function normalizeFsPath(filePath: string): string {
  if (WINDOWS_PATH_RE.test(filePath)) {
    return filePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  }
  return filePath.replace(/\/+$/, '')
}

export function projectOptionKey(workspace: string, project: string): string {
  return `${workspace}::${project}`
}

export function useWorkspaceMemoryRepoScope(): WorkspaceMemoryRepoScope {
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const activeWorkspaceKey = useAppStore((s) => s.activeWorkspaceKey)
  const executionHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId)
  const activeWorktree = useAppStore((s) =>
    activeWorktreeId ? (s.getKnownWorktreeById(activeWorktreeId) ?? null) : null
  )
  const activeRepo = useRepoById(activeWorktree?.repoId ?? null)
  const repos = useAppStore((s) => s.repos)
  const projectGroups = useAppStore((s) => s.projectGroups)
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))

  const { folderWorkspace } = useMemo(
    () =>
      getAttachedWorktreesForFolderWorkspace({
        executionHostId,
        activeWorkspaceKey,
        activeWorktreeId,
        folderWorkspaces,
        childrenByParentIdentity: new Map()
      }),
    [executionHostId, activeWorkspaceKey, activeWorktreeId, folderWorkspaces]
  )

  return useMemo(() => {
    const repoIds = new Set<string>()
    const repoPaths = new Set<string>()
    const groupIds = new Set<string>()

    if (folderWorkspace) {
      repoIds.add(folderWorkspace.id)
      repoPaths.add(normalizeFsPath(folderWorkspace.folderPath))
      groupIds.add(folderWorkspace.id)
      if (folderWorkspace.projectGroupId) {
        groupIds.add(folderWorkspace.projectGroupId)
        const group = findIndexedProjectGroupOwner(
          projectGroups,
          folderWorkspace.projectGroupId,
          folderWorkspace.executionHostId ?? undefined
        )
        for (const repo of getFolderSourceRepos(repos, projectGroups, group)) {
          repoIds.add(repo.id)
          repoPaths.add(normalizeFsPath(repo.path))
        }
      }
    } else if (activeRepo) {
      repoIds.add(activeRepo.id)
      repoPaths.add(normalizeFsPath(activeRepo.path))
      if (activeRepo.projectGroupId) {
        groupIds.add(activeRepo.projectGroupId)
        const group = findIndexedProjectGroupOwner(
          projectGroups,
          activeRepo.projectGroupId,
          executionHostId ?? undefined
        )
        for (const repo of getFolderSourceRepos(repos, projectGroups, group)) {
          repoIds.add(repo.id)
          repoPaths.add(normalizeFsPath(repo.path))
        }
      }
    }

    return {
      isMultiRoot: Boolean(folderWorkspace) || repoIds.size > 1,
      primaryRepoId: activeRepo?.id ?? folderWorkspace?.id ?? null,
      primaryRepoPath: activeRepo
        ? normalizeFsPath(activeRepo.path)
        : folderWorkspace
          ? normalizeFsPath(folderWorkspace.folderPath)
          : null,
      repoIds,
      repoPaths,
      groupIds
    }
  }, [activeRepo, executionHostId, folderWorkspace, projectGroups, repos])
}

export function buildRightSidebarProjectOptions(
  snapshot: AiMemoryBootstrapSnapshot | null,
  scope: WorkspaceMemoryRepoScope
): RightSidebarMemoryProjectOption[] {
  if (!snapshot) {
    return []
  }
  const remoteByKey = new Map<string, AiMemoryRemoteProject>(
    snapshot.projects.map((p) => [projectOptionKey(p.workspace, p.project), p])
  )
  const isRepoInScope = (repo: AiMemoryLinkedRepoView): boolean =>
    scope.repoIds.has(repo.repoId) ||
    scope.repoPaths.has(normalizeFsPath(repo.repoPath)) ||
    (repo.projectGroupId != null && scope.groupIds.has(repo.projectGroupId))

  const workspaceOptions: RightSidebarMemoryProjectOption[] = []
  const seen = new Set<string>()
  const scopedRepos = snapshot.linkedRepos.filter(isRepoInScope)
  scopedRepos.sort((a, b) => {
    const aPrimary =
      a.repoId === scope.primaryRepoId || normalizeFsPath(a.repoPath) === scope.primaryRepoPath
    const bPrimary =
      b.repoId === scope.primaryRepoId || normalizeFsPath(b.repoPath) === scope.primaryRepoPath
    if (aPrimary !== bPrimary) {
      return aPrimary ? -1 : 1
    }
    return a.repoName.localeCompare(b.repoName)
  })

  for (const repo of scopedRepos) {
    if (!repo.link) {
      continue
    }
    const key = projectOptionKey(repo.link.workspace, repo.link.project)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const remote = remoteByKey.get(key)
    workspaceOptions.push({
      key,
      workspace: repo.link.workspace,
      project: repo.link.project,
      label:
        repo.repoName.toLowerCase() === repo.link.project.toLowerCase()
          ? repo.link.project
          : `${repo.repoName} (${repo.link.project})`,
      repoName: repo.repoName,
      pageCount: remote?.pageCount,
      inActiveWorkspace: true
    })
  }

  const otherOptions: RightSidebarMemoryProjectOption[] = []
  for (const remote of snapshot.projects) {
    const key = projectOptionKey(remote.workspace, remote.project)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    otherOptions.push({
      key,
      workspace: remote.workspace,
      project: remote.project,
      label: remote.project,
      pageCount: remote.pageCount,
      inActiveWorkspace: false
    })
  }

  return [...workspaceOptions, ...otherOptions]
}
