import {
  currentWindowKey,
  currentWindowProjectScope,
  isMainWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { getProjectGroupingSettings } from '#shared/project/grouping/project-grouping-settings'
import { filterReposForProjectWindow } from '#shared/sidebar-list/project-window-scope'
import { projectFoldKeys, type ProjectFoldsRequest } from '#shared/window-ownership/project-folds'

function projectSidebar(windowKey: string) {
  const state = useAppStore.getState()
  const scope = currentWindowProjectScope()
  if (
    windowKey !== currentWindowKey() ||
    (!isMainWindow() && !scope) ||
    scope?.kind === 'pending' ||
    scope?.kind === 'tab' ||
    state.groupBy !== 'repo'
  ) {
    return
  }
  return { state, scope }
}

function windowKeys({ windowKey, targets }: ProjectFoldsRequest): (string | null)[] {
  const sidebar = projectSidebar(windowKey)
  if (!sidebar) {
    return []
  }
  const { state, scope } = sidebar
  return projectFoldKeys(
    targets,
    scope ? filterReposForProjectWindow(state.repos, scope) : state.repos,
    getProjectHostSetupProjectionFromState(state),
    getProjectGroupingSettings(state.settings)
  )
}

export async function projectFolds(request: ProjectFoldsRequest): Promise<void> {
  const keys = windowKeys(request)
  const key = keys[0]
  const apply = await window.api.ui.projectFolds?.(request.requestId, keys)
  const saved = request.collapsed
  if (!apply || saved === undefined || !key) {
    return
  }
  // The committed heading can outlive the repo that selected it.
  const current = projectSidebar(request.windowKey)?.state.collapsedGroups
  if (current && current.has(key) !== saved) {
    const next = new Set(current)
    if (saved) {
      next.add(key)
    } else {
      next.delete(key)
    }
    useAppStore.setState({ collapsedGroups: next })
  }
}
