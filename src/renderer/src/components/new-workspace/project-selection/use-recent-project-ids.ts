import { useCallback } from 'react'
import { RECENT_PROJECT_LIMIT } from '@/lib/workspace/creation/start-page-project-shortcut'
import type { Worktree } from '#shared/worktree/types'
import { useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  NEW_WORKSPACE_PROJECT_GROUP_OPTION_PREFIX,
  type NewWorkspaceProjectOption
} from '@/lib/workspace/creation/new-workspace-project-options'
import { projectComboboxSections } from './project-combobox-matching'
import type { ProjectMenuTrigger } from './ProjectComboboxRow'

const newestByRows = new WeakMap<readonly Worktree[], Map<string, number>>()
function newestInRepo(worktrees: readonly Worktree[]) {
  const cached = newestByRows.get(worktrees)
  if (cached) {
    return cached
  }
  const newestByProject = new Map<string, number>()
  for (const worktree of worktrees) {
    const projectId = worktree.projectId
    if (projectId === undefined || projectId === '') {
      continue
    }
    const createdAt = worktree.createdAt ?? 0
    const seen = newestByProject.get(projectId)
    if (seen === undefined || createdAt > seen) {
      newestByProject.set(projectId, createdAt)
    }
  }
  newestByRows.set(worktrees, newestByProject)
  return newestByProject
}

/** Use each project’s newest workspace creation as recency; it matches this picker’s action without separate persisted state. */
function orderProjects(newestByProject: Map<string, number>): string[] {
  return [...newestByProject.entries()]
    .sort((a, b) => b[1] - a[1])
    .flatMap(([projectId]) => [
      projectId,
      // Folder-group options carry a prefixed id, so both forms resolve.
      `${NEW_WORKSPACE_PROJECT_GROUP_OPTION_PREFIX}${projectId}`
    ])
}

type Catalog = Readonly<Record<string, readonly Worktree[]>>
const recentByCatalog = new WeakMap<Catalog, string[]>()

function recentProjectIds(catalog: Catalog): string[] {
  const cached = recentByCatalog.get(catalog)
  if (cached) {
    return cached
  }
  const combined = new Map<string, number>()
  for (const rows of Object.values(catalog)) {
    for (const [id, time] of newestInRepo(rows)) {
      combined.set(id, Math.max(combined.get(id) ?? time, time))
    }
  }
  const ids = orderProjects(combined)
  recentByCatalog.set(catalog, ids)
  return ids
}

const empty: string[] = []
function useRecentProjectIds(open: boolean): string[] {
  return useAppStoreFieldsWhen(
    open,
    ['worktreesByRepo'],
    useShallow((state) => recentProjectIds(selectWorktreesByRepo(state))),
    empty
  )
}

export function useProjectSections(
  options: readonly NewWorkspaceProjectOption[],
  menu?: ProjectMenuTrigger
) {
  const searchInMenu = Boolean(menu)
  const defaultRecentIds = useRecentProjectIds(!searchInMenu)
  const recentIds = menu?.recentIds ?? defaultRecentIds
  const sidebarOrder = menu?.sidebarOrder
  return useCallback(
    (query: string) =>
      projectComboboxSections(
        options,
        query,
        recentIds,
        searchInMenu ? RECENT_PROJECT_LIMIT : undefined,
        sidebarOrder
      ),
    [options, recentIds, searchInMenu, sidebarOrder]
  )
}
