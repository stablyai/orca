import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { compareDisplayName } from '#shared/worktree/display-name-order'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'

export type SkillInstallWorkspaceChoice = {
  id: string
  label: string
  kind: 'worktree' | 'folder'
  /** Set only when another choice has the same name and kind. */
  path?: string
}

function belongsToEnvironment(
  value: Worktree | FolderWorkspace,
  machineId: string,
  repo?: Repo
): boolean {
  const folder = 'folderPath' in value
  const hostId = folder
    ? value.executionHostId
    : (value.hostId ??
      repo?.executionHostId ??
      (repo?.connectionId ? (`ssh:${repo.connectionId}` as const) : undefined))
  const runtimeOwner = folder ? null : value.runtimeOwnerEnvironmentId
  if (machineId !== 'local') {
    return runtimeOwner === machineId || hostId === `runtime:${machineId}`
  }
  return !runtimeOwner && (!hostId || hostId === 'local')
}

export function skillInstallWorkspaceChoices(input: {
  environmentId: string
  worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
  folderWorkspaces: readonly FolderWorkspace[]
  repos: readonly Repo[]
}): SkillInstallWorkspaceChoice[] {
  const repos = new Map(input.repos.map((repo) => [repo.id, repo]))
  const worktrees = Object.values(input.worktreesByRepo)
    .flat()
    .filter((value) => belongsToEnvironment(value, input.environmentId, repos.get(value.repoId)))
    .map((value) => ({
      id: value.id,
      label: value.displayName,
      kind: 'worktree' as const,
      path: value.path
    }))
  const folders = input.folderWorkspaces
    .filter((value) => belongsToEnvironment(value, input.environmentId))
    .map((value) => ({
      id: value.id,
      label: value.name,
      kind: 'folder' as const,
      path: value.folderPath
    }))
  const choices = [...worktrees, ...folders].sort((left, right) =>
    compareDisplayName(left.label, right.label)
  )
  const firstPaths = new Map<string, string>()
  const ambiguousLabels = new Set<string>()
  for (const { kind, label, path } of choices) {
    const key = `${kind}:${label}`
    const firstPath = firstPaths.get(key)
    if (firstPath === undefined) {
      firstPaths.set(key, path)
    } else if (firstPath !== path) {
      ambiguousLabels.add(key)
    }
  }
  return choices.map(({ id, label, kind, path }) =>
    ambiguousLabels.has(`${kind}:${label}`) ? { id, label, kind, path } : { id, label, kind }
  )
}

export function searchSkillInstallWorkspaceChoices(
  choices: readonly SkillInstallWorkspaceChoice[],
  query: string
): readonly SkillInstallWorkspaceChoice[] {
  const trimmed = query.trim()
  if (!trimmed) {
    return choices
  }
  const terms = foldSearchText(trimmed).split(/\s+/).map(toComposedSearchQuery)
  return choices.filter((choice) => {
    const kindLabel = choice.kind === 'worktree' ? 'git worktree' : 'folder'
    const searchTarget = foldSearchText(`${choice.label} ${choice.path ?? ''} ${kindLabel}`)
    return terms.every((term) => includesComposedSearchText(searchTarget, term))
  })
}
