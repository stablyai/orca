import { getRepoExecutionHostId } from '../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../shared/folder-workspaces/folder-workspace-host-id'
import { folderWorkspaceToWorktree } from '../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { Repo } from '../../shared/repository/repo-types'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type {
  TaskWorkspacePlacement,
  TaskWorkspaceRoutingInput
} from '../../shared/rpc-contract/orchestration/task-workspace-routing-params'
import { folderIdOfSelector } from '../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../shared/worktree/id'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  repoMatchesBotTaskProject,
  workspaceMatchesBotTask,
  type BotTaskReference
} from './bot-task-workspace-reference'
import {
  foldersLinkedByChildren,
  isTaskChild,
  showChild,
  type TaskFolder,
  type TaskWorkspaceChildRuntime
} from './bot-task-workspace-children'

type PlacementRuntime = Pick<
  OrcaRuntimeService,
  | 'listVisibleProjectGroups'
  | 'listVisibleFolderWorkspaces'
  | 'listVisibleRepos'
  | 'showManagedTerminalWorkspace'
  | 'showRepo'
> &
  TaskWorkspaceChildRuntime

type PlacementInput = TaskWorkspaceRoutingInput & {
  repo?: string
  worktree?: string
}

function refuse(message: string): never {
  throw new OrchestrationError('invalid_argument', message, { effectsApplied: false })
}

function groupForFolder(folder: FolderWorkspace, groups: readonly ProjectGroup[]) {
  const hostId = getFolderWorkspaceHostId(folder, groups)
  const matching = groups.filter(
    (row) => row.id === folder.projectGroupId && getRepoExecutionHostId(row) === hostId
  )
  const group = matching.length === 1 ? matching[0] : undefined
  return group && { id: group.id, name: group.name, hostId }
}

function isInGroup(
  repo: Repo,
  group: TaskFolder['group'],
  groups: readonly ProjectGroup[]
): boolean {
  if (getRepoExecutionHostId(repo) !== group.hostId) {
    return false
  }
  const seen = new Set<string>()
  let id = repo.projectGroupId
  while (id && !seen.has(id)) {
    if (id === group.id) {
      return true
    }
    seen.add(id)
    id = groups.find(
      (row) => row.id === id && getRepoExecutionHostId(row) === group.hostId
    )?.parentGroupId
  }
  return false
}

function describeFolders(folders: readonly TaskFolder[]): string {
  return folders
    .map(({ row, group }) => `${group.name} / ${row.name} (folder:${row.id}, ${group.hostId})`)
    .join(', ')
}

function describeGroups(groups: readonly ProjectGroup[]): string {
  return groups.map((row) => `${row.name} (${row.id}, ${getRepoExecutionHostId(row)})`).join(', ')
}

function describeRepos(repos: readonly Repo[]): string {
  return repos
    .map((row) => `${row.displayName} (id:${row.id}, ${getRepoExecutionHostId(row)})`)
    .join(', ')
}

export async function resolveBotTaskWorkspace(
  runtime: PlacementRuntime,
  input: PlacementInput,
  task: { reference?: BotTaskReference; label: string; folderName: string },
  previous?: TaskWorkspacePlacement
): Promise<TaskWorkspacePlacement> {
  const { reference, label } = task
  const groups = runtime.listVisibleProjectGroups()
  const worktreeFolder = input.worktree && folderIdOfSelector(input.worktree)
  const folderSelector = input.folder ?? (worktreeFolder ? input.worktree : undefined)
  const explicitFolder = folderSelector && folderIdOfSelector(folderSelector)
  if (folderSelector && !explicitFolder) {
    refuse('Select the task Folder with folder:<id>.')
  }
  if (input.scope === 'folder' && (input.repo || (input.worktree && !worktreeFolder))) {
    refuse('Folder scope runs in the task Folder. Use repo scope to select a repo worktree.')
  }
  if (worktreeFolder && explicitFolder && worktreeFolder !== explicitFolder) {
    refuse('--worktree and --task-folder must select the same Folder for folder scope.')
  }
  if (input.scope === 'repo' && worktreeFolder) {
    refuse('Use --task-folder to select the parent Folder for repo scope.')
  }
  if (previous && explicitFolder && `folder:${explicitFolder}` !== previous.folder.selector) {
    refuse('This delivery already belongs to a different task Folder.')
  }
  const selectedGroup = input.group && groups.filter((group) => group.id === input.group)
  if (selectedGroup && !selectedGroup.length) {
    refuse(
      `Group ${input.group} was not found. Choose from ${describeGroups(groups) || 'the Groups on this Orca'}.`
    )
  }
  const storedFolder = previous && folderIdOfSelector(previous.folder.selector)
  const folderId = explicitFolder || storedFolder
  const repos = runtime.listVisibleRepos().filter((repo) => !isFolderRepo(repo))
  const explicitRepo = input.repo ? await runtime.showRepo(input.repo) : undefined
  const project = reference?.project
  if (
    explicitRepo &&
    (isFolderRepo(explicitRepo) || (project && !repoMatchesBotTaskProject(explicitRepo, project)))
  ) {
    refuse(
      `Repo ${explicitRepo.displayName} does not match the repository in ${reference?.url ?? 'the task scope'}.`
    )
  }
  const relevantRepos = explicitRepo
    ? [explicitRepo]
    : project
      ? repos.filter((repo) => repoMatchesBotTaskProject(repo, project))
      : []
  const eligible = runtime.listVisibleFolderWorkspaces().flatMap((row) => {
    const group = groupForFolder(row, groups)
    return group &&
      !row.isArchived &&
      (!input.group || group.id === input.group) &&
      (!folderId || row.id === folderId) &&
      (!previous || (group.id === previous.group.id && group.hostId === previous.group.hostId))
      ? [{ row, group }]
      : []
  })
  let candidates = reference
    ? eligible.filter(({ row }) =>
        workspaceMatchesBotTask(folderWorkspaceToWorktree(row), reference)
      )
    : folderId
      ? eligible
      : []
  if (reference && !candidates.length && eligible.length) {
    candidates = await foldersLinkedByChildren(runtime, reference, eligible)
  }
  if (input.scope === 'repo' && relevantRepos.length && !folderId) {
    candidates = candidates.filter(({ group }) =>
      relevantRepos.some((repo) => isInGroup(repo, group, groups))
    )
  }
  if (candidates.length > 1) {
    refuse(
      `Multiple task Folders match ${label}. Use --task-folder to select one: ${describeFolders(candidates)}.`
    )
  }
  const folder = candidates[0]
  if (!folder) {
    const expected =
      selectedGroup ||
      groups.filter((group) =>
        relevantRepos.some(
          (repo) =>
            repo.projectGroupId === group.id &&
            getRepoExecutionHostId(repo) === getRepoExecutionHostId(group)
        )
      )
    const where = expected.length
      ? ` in ${describeGroups(expected)}`
      : '; select its Group with --group'
    if (folderId) {
      refuse(
        `Folder folder:${folderId} is missing, archived, or does not belong to ${label}${where}.`
      )
    }
    refuse(
      `No task Folder was found for ${label}${where}. Create a Folder Workspace named "${task.folderName}" or link the task to an existing Folder, then try again.`
    )
  }

  const parent = `folder:${folder.row.id}` as const
  const openedFolder = await runtime.showManagedTerminalWorkspace(parent)
  if (openedFolder.id !== parent || openedFolder.hostId !== folder.group.hostId) {
    refuse(`Folder ${parent} does not resolve on ${folder.group.hostId}.`)
  }
  const placement = { group: folder.group, folder: { selector: parent, name: folder.row.name } }
  if (input.scope === 'folder') {
    return { ...placement, workspace: { kind: 'folder', selector: parent, name: folder.row.name } }
  }

  const selected = input.worktree
    ? await showChild(runtime, input.worktree, folder.group.hostId)
    : undefined
  if (input.worktree && (!selected || !isTaskChild(selected, folder))) {
    refuse(
      `Workspace ${input.worktree} must be a live child of ${parent} on ${folder.group.hostId}.`
    )
  }
  const possibleRepos =
    relevantRepos.length || project
      ? relevantRepos
      : selected
        ? repos.filter((repo) => repo.id === selected.repoId)
        : []
  const targets = possibleRepos.filter(
    (repo) =>
      (!selected || selected.repoId === repo.id) &&
      isInGroup(repo, folder.group, groups) &&
      (!previous?.workspace.repoId || previous.workspace.repoId === repo.id)
  )
  if (targets.length !== 1) {
    refuse(
      targets.length
        ? `Multiple repos match ${label}. Use --repo to select one: ${describeRepos(targets)}.`
        : `No eligible Git repo matches ${label} in ${folder.group.name} on ${folder.group.hostId}. Check --repo and the task URL.`
    )
  }
  const repo = targets[0]!
  const lineage = await runtime.listWorkspaceLineage()
  const worktreeIds = Object.values(lineage).flatMap((edge) => {
    if (edge.parentWorkspaceKey !== parent || !edge.childWorkspaceKey.startsWith('worktree:')) {
      return []
    }
    const id = edge.childWorkspaceKey.slice('worktree:'.length)
    return splitWorktreeId(id)?.repoId === repo.id ? [id] : []
  })
  const children = selected
    ? [selected]
    : (
        await Promise.all(
          worktreeIds.map((id) => showChild(runtime, `id:${id}`, folder.group.hostId))
        )
      ).flatMap((row) => (row && isTaskChild(row, folder) ? [row] : []))
  const linked = children.filter((row) => workspaceMatchesBotTask(row, reference))
  const usable = linked.length ? linked : children
  if (usable.length > 1) {
    refuse(
      `Multiple child worktrees match ${label}. Use --worktree to select one: ${usable.map((row) => `id:${row.id}`).join(', ')}.`
    )
  }
  const child = usable[0]
  if (child) {
    const selector = `id:${child.id}`
    const resolved = await runtime.showManagedTerminalWorkspace(selector)
    if (
      resolved.hostId !== folder.group.hostId ||
      resolved.id !== child.id ||
      resolved.instanceId !== child.instanceId
    ) {
      refuse(
        `Workspace ${selector} does not resolve to the selected child on ${folder.group.hostId}.`
      )
    }
    return {
      ...placement,
      workspace: { kind: 'worktree', selector, name: child.displayName, repoId: repo.id }
    }
  }
  const creationRepo = await runtime.showRepo(`id:${repo.id}`)
  if (creationRepo.id !== repo.id || getRepoExecutionHostId(creationRepo) !== folder.group.hostId) {
    refuse(`Repo id:${repo.id} does not resolve on ${folder.group.hostId}.`)
  }
  return {
    ...placement,
    workspace: { kind: 'new-child', parent, repoId: repo.id, repoName: repo.displayName }
  }
}
