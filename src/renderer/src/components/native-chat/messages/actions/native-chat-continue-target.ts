import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { getLocalRepoProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { getCachedLocalProjectRuntimeWslContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import { wslGitDistroOfRuntime } from '#shared/execution-host/project-execution-runtime'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { refreshGitBashBeforeCreate } from '@/lib/workspace/creation/setup/refresh-git-bash-before-create'
import { isTwinWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import { resolveStructuredAgentSessionOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { resolveCreatedWorkspaceOtherOwner } from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import {
  folderWorkspaceToWorktree,
  projectGroupIdFromRepoId
} from '#shared/folder-workspaces/folder-workspace-worktree'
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
  const platform = getRendererAppPlatform()
  const distros = new Map<string, string | undefined>()
  if (platform === 'win32') {
    const context = getCachedLocalProjectRuntimeWslContext()
    const projectRepos = new Set(state.projects.flatMap((project) => project.sourceRepoIds))
    for (const repo of repos.values()) {
      if (!projectRepos.has(repo.id)) {
        continue
      }
      const runtime = getLocalRepoProjectExecutionRuntimeContext(state, repo.id, platform, context)
      if (runtime?.status === 'repair-required') {
        repos.delete(repo.id)
        continue
      }
      const configured = wslGitDistroOfRuntime(runtime)
      const unc = configured && parseWslUncPath(repo.path)?.distro
      distros.set(
        repo.id,
        unc && unc.toLowerCase() !== configured?.toLowerCase() ? unc : configured
      )
    }
  }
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
    const folder = projectGroupIdFromRepoId(row.repoId) !== null
    if (!repo && !folder) {
      continue
    }
    const wslDistro = folder ? parseWslUncPath(row.path)?.distro : distros.get(row.repoId)
    const branch = row.branch?.replace(/^refs\/heads\//, '') ?? ''
    const label = [repo?.displayName, row.displayName, branch]
      .filter((part, index, all) => part && all.indexOf(part) === index)
      .join(' · ')
    choices.set(row.id, {
      id: row.id,
      repoId: row.repoId,
      instanceId: row.instanceId,
      wslDistro,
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
  const destinations = [...choices.values()]
    .filter((row) => row.wslDistro === source.wslDistro)
    .sort(
      (a, b) =>
        Number(a.repoId !== source.repoId) - Number(b.repoId !== source.repoId) ||
        a.label.localeCompare(b.label)
    )
  return { source, destinations, canCreate }
}

function sameWorkspace(a: ContinueWorkspace, b: ContinueWorkspace) {
  return (
    a.id === b.id &&
    a.wslDistro === b.wslDistro &&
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
  try {
    const after = readContinueCatalog(source.id)
    const result = after.destinations.find((row) => row.id === created.worktree.id)
    if (
      !resolveCreatedWorkspaceOtherOwner(created, 'local', { repoId: source.repoId }) &&
      sameWorkspace(after.source, source) &&
      result &&
      result.repoId === source.repoId &&
      result.branch === branch &&
      result.instanceId === created.worktree.instanceId
    ) {
      return result.id
    }
  } catch {
    // The source can disappear while the worktree is being created.
  }
  throw new Error(
    translate(
      'chat.continue.created',
      'The worktree was created. Open it from the sidebar and verify its branch before continuing.'
    )
  )
}
