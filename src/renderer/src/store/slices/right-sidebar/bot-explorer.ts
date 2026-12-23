import { basename, dirname } from '@/lib/path'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { workspaceIsProvenLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { Bot } from '../../../../../shared/bot-types'
import { resolveWorkspaceAgent } from '../../../../../shared/bots/workspace-agent-resolution'
import { isRepoOnCatalogHost } from '../../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getRepoMainWorktreeId, worktreeIdsEqual } from '../../../../../shared/worktree/id'

export type BotExplorerChoice = { projectId: string; worktreeId: string }
export const botExplorerKeys = [
  ...workspaceOwnerKeys,
  'orcaProfileAuthStatus',
  'projects',
  'projectHostSetups'
] as const

type ExplorerState = Pick<AppState, (typeof botExplorerKeys)[number]>

export function resolveBotExplorer(
  state: ExplorerState,
  bots: readonly Bot[],
  choice?: BotExplorerChoice
) {
  const home = state.activeWorktreeId
  if (
    !home ||
    !selectBotsEnabled(state) ||
    (state.activeWorkspaceExecutionHostId ?? 'local') !== 'local'
  ) {
    return null
  }
  const context = resolveWorkspaceAgent(bots, home, 'local')
  const projectId = context?.agent.projectId
  if (
    !context?.isOwnWorkspace ||
    context.agent.shareViewer ||
    !projectId ||
    !workspaceIsProvenLocal(state, home)
  ) {
    return null
  }
  const project = state.projects.find((entry) => entry.id === projectId)
  if (!project) {
    return null
  }

  const repoIds = new Set(project.sourceRepoIds)
  const paths = new Set<string>()
  for (const member of project.members ?? []) {
    if (member.sourceHostId && member.sourceHostId !== 'local') {
      continue
    }
    if (member.repoId) {
      repoIds.add(member.repoId)
    } else if (member.sourcePath) {
      paths.add(normalizeRuntimePathForComparison(member.sourcePath))
    }
  }
  for (const setup of state.projectHostSetups) {
    if (
      setup.projectId === projectId &&
      setup.hostId === 'local' &&
      setup.setupState === 'ready' &&
      !setup.runtimeOwnerEnvironmentId &&
      isRepoOnCatalogHost(setup)
    ) {
      repoIds.add(setup.repoId)
    }
  }

  const entries: { value: string; label: string; path: string }[] = []
  const seen = new Set<string>()
  let selectedRepo: AppState['repos'][number] | null = null
  function add(id: string, path: string, label: string) {
    const key = normalizeRuntimePathForComparison(path)
    if (id !== home && key && !seen.has(key) && workspaceIsProvenLocal(state, id)) {
      seen.add(key)
      entries.push({ value: id, label, path })
    }
  }
  // Both Git and registered folder projects have a real root row. Never substitute a child checkout.
  for (const repo of state.repos) {
    if (
      !isRepoOnCatalogHost(repo) ||
      (!repoIds.has(repo.id) && !paths.has(normalizeRuntimePathForComparison(repo.path)))
    ) {
      continue
    }
    const rootId = getRepoMainWorktreeId(repo)
    const root = selectWorktreesByRepo(state)[repo.id]?.find(
      (row) =>
        row.isMainWorktree &&
        !row.isBare &&
        !row.prunable &&
        !row.removing &&
        !row.runtimeOwnerEnvironmentId &&
        (row.hostId ?? 'local') === 'local' &&
        worktreeIdsEqual(row.id, rootId)
    )
    if (
      root &&
      normalizeRuntimePathForComparison(root.taskFolderRoot ?? root.path) ===
        normalizeRuntimePathForComparison(repo.path)
    ) {
      add(root.id, root.path, repo.displayName)
      if (root.id === choice?.worktreeId) {
        selectedRepo = repo
      }
    }
  }
  // A direct member path alone doesn't grant file access. Require an existing folder workspace.
  for (const folder of paths.size ? selectFolderWorkspaces(state) : []) {
    if (
      paths.has(normalizeRuntimePathForComparison(folder.folderPath)) &&
      isRepoOnCatalogHost(folder)
    ) {
      add(folderWorkspaceKey(folder.id), folder.folderPath, folder.name)
    }
  }
  if (!entries.length) {
    return null
  }
  const byLabel = Map.groupBy(entries, (entry) => entry.label)
  const targets = entries.map(({ value, label, path }) => {
    const parent = dirname(path)
    return {
      value,
      label: byLabel.get(label)!.length > 1 ? `${label} · ${basename(parent) || parent}` : label
    }
  })
  const selected =
    choice?.projectId === projectId && targets.find((target) => target.value === choice.worktreeId)
  return {
    home,
    projectId,
    targets,
    selectedRepo: selected ? selectedRepo : null,
    effectiveWorktreeId: selected ? selected.value : home
  }
}
