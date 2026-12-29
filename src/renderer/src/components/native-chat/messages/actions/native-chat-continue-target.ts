import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { refreshGitBashBeforeCreate } from '@/lib/workspace/creation/setup/refresh-git-bash-before-create'
import { isTwinWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import { resolveStructuredAgentSessionOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { resolveCreatedWorkspaceOtherOwner } from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import { folderWorkspaceToWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { isBranchNameValid } from '#shared/git/branch-switch-target'
import { slugifyForWorkspaceName } from '#shared/workspace/naming/workspace-name'
import type { ContinueCatalog, ContinueChoice, ContinueWorkspace } from './ContinueChatPicker'

function unavailable(): never {
  throw new Error(
    translate(
      'chat.continue.unavailable',
      'The workspace is unavailable or has changed. Open the picker again.'
    )
  )
}

export function readContinueCatalog(sourceId: string): ContinueCatalog {
  const state = useAppStore.getState()
  const rows = [
    ...state.allWorktrees(),
    ...selectFolderWorkspaces(state).map(folderWorkspaceToWorktree)
  ]
  const choices = new Map<string, ContinueWorkspace>()
  const repos = new Map(state.repos.filter(isRepoOnCatalogHost).map((repo) => [repo.id, repo]))
  for (const row of rows) {
    if (
      row.isArchived ||
      row.isBare ||
      row.unverified ||
      row.botOwner ||
      row.removing ||
      row.removalRecorded ||
      row.removalError ||
      row.prunable ||
      row.uncheckedInWslDistro ||
      row.runtimeOwnerEnvironmentId ||
      (row.hostId && row.hostId !== 'local') ||
      isTwinWorkspace(state, row.id) ||
      resolveStructuredAgentSessionOwner(state, row.id) !== 'local'
    ) {
      continue
    }
    const repo = repos.get(row.repoId)
    const branch = row.branch?.replace(/^refs\/heads\//, '') ?? ''
    const label = [repo?.displayName, row.displayName, branch]
      .filter((part, index, all) => part && all.indexOf(part) === index)
      .join(' · ')
    choices.set(row.id, {
      id: row.id,
      repoId: row.repoId,
      instanceId: row.instanceId,
      path: row.path,
      branch,
      label: label || row.path
    })
  }
  const source = choices.get(sourceId)
  if (!source) {
    return unavailable()
  }
  choices.delete(sourceId)
  const repo = repos.get(source.repoId)
  const canCreate =
    !!repo &&
    repo.kind !== 'folder' &&
    isBranchNameValid(source.branch) &&
    !rows.some((row) => row.id === sourceId && row.taskFolderRoot)
  const destinations = [...choices.values()].sort(
    (a, b) =>
      Number(a.repoId !== source.repoId) - Number(b.repoId !== source.repoId) ||
      a.label.localeCompare(b.label)
  )
  return { source, destinations, canCreate }
}

function sameWorkspace(a: ContinueWorkspace, b: ContinueWorkspace) {
  return (
    a.id === b.id &&
    a.instanceId === b.instanceId &&
    a.repoId === b.repoId &&
    a.path === b.path &&
    a.branch === b.branch
  )
}

export async function resolveContinueDestination(
  catalog: ContinueCatalog,
  choice: ContinueChoice
): Promise<string> {
  const { source } = catalog
  const current = readContinueCatalog(source.id)
  if (!sameWorkspace(current.source, source)) {
    return unavailable()
  }
  if (choice.kind === 'workspace') {
    const destination = choice.destination
    if (
      (destination.repoId !== source.repoId && !choice.confirmed) ||
      !current.destinations.some((row) => sameWorkspace(row, destination))
    ) {
      return unavailable()
    }
    return destination.id
  }
  const branch = choice.branch
  if (
    !current.canCreate ||
    !isBranchNameValid(branch) ||
    branch === source.branch ||
    current.destinations.some((row) => row.repoId === source.repoId && row.branch === branch)
  ) {
    return unavailable()
  }
  refreshGitBashBeforeCreate()
  const created = await appStoreActions.createWorktree({
    repoId: source.repoId,
    name: slugifyForWorkspaceName(branch) || 'continue',
    branchNameOverride: branch,
    baseBranch: source.branch,
    setupDecision: 'skip',
    options: {
      executionHostId: 'local',
      branchIntent: choice.kind === 'branch' ? 'open-existing-v2' : 'create-exact'
    }
  })
  const after = readContinueCatalog(source.id)
  const result = after.destinations.find((row) => row.id === created.worktree.id)
  if (
    resolveCreatedWorkspaceOtherOwner(created, 'local', { repoId: source.repoId }) ||
    !sameWorkspace(after.source, source) ||
    !result ||
    result.repoId !== source.repoId ||
    result.branch !== branch ||
    result.instanceId !== created.worktree.instanceId
  ) {
    throw new Error(
      translate(
        'chat.continue.created',
        'The worktree was created. Open it from the sidebar and verify its branch before continuing.'
      )
    )
  }
  return result.id
}
