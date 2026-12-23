import type { LocalhostWorktreeLabelRoute } from '../../../../shared/workspace/ports/localhost-worktree-labels'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { Project } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorkspacePort } from '../../../../shared/workspace/ports/workspace-ports'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { localhostWorktreeLabelRouteForPort } from './workspace-port-localhost-label'

// Share port → repo → workspace → project routing across reactive and imperative surfaces.
type LocalhostLabelLookupState = {
  settings?: Pick<GlobalSettings, 'localhostWorktreeLabelsEnabled'> | null
  repos?: readonly Repo[]
  projects?: readonly Project[]
  getKnownWorktreeById?: (worktreeId: string) => { projectId?: string | null } | null | undefined
}

export function resolveLocalhostLabelRouteForPort(
  state: LocalhostLabelLookupState,
  port: WorkspacePort
): LocalhostWorktreeLabelRoute | null {
  if (port.kind !== 'workspace') {
    return null
  }
  const repo = (state.repos ?? []).find((entry) => entry.id === port.owner.repoId) ?? null
  const worktree = state.getKnownWorktreeById?.(port.owner.worktreeId) ?? null
  const project = worktree?.projectId
    ? ((state.projects ?? []).find((entry) => entry.id === worktree.projectId) ?? null)
    : null
  return localhostWorktreeLabelRouteForPort({ port, repo, project, settings: state.settings })
}

export function useLocalhostLabelRouteForPort(
  port: WorkspacePort
): LocalhostWorktreeLabelRoute | null {
  const localhostWorktreeLabelsEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.localhostWorktreeLabelsEnabled === true
  )
  const portWorktreeId = port.kind === 'workspace' ? port.owner.worktreeId : null
  const portRepoId = port.kind === 'workspace' ? port.owner.repoId : null
  const repo = useAppStoreKey('repos', (repos) =>
    portRepoId ? ((repos ?? []).find((entry) => entry.id === portRepoId) ?? null) : null
  )
  const worktree = useAppStore((s) =>
    portWorktreeId ? (s.getKnownWorktreeById?.(portWorktreeId) ?? null) : null
  )
  const project = useAppStoreKey('projects', (projects) =>
    worktree?.projectId
      ? ((projects ?? []).find((entry) => entry.id === worktree.projectId) ?? null)
      : null
  )
  return localhostWorktreeLabelRouteForPort({
    port,
    repo,
    project,
    settings: { localhostWorktreeLabelsEnabled }
  })
}
