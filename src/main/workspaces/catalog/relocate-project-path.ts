import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  ProjectHostSetupUpdateArgs,
  ProjectHostSetupUpdateResult
} from '../../../shared/project/project-types'
import {
  getRepoExecutionHostId,
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isConfirmedStaleFolderPathStatus } from '../../../shared/folder-workspaces/folder-workspace-path-status'
import {
  normalizeRuntimePathForComparison,
  rebasePathInsideRoot
} from '../../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { rewriteWorktreeIdPath, splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { windowsDriveSeparatorKey } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  getGitRepoRootAsync,
  inspectGitRepoAccessAsync
} from '../../git/repositories/discovery/repo-detection'
import { retireAtRestCommandContext } from '../../native-chat/agent-session-wire/options/at-rest-command-context'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { RelocatedWorktreePair } from '../../persistence/loading-store/project-catalog/relocate-project-path-record'
import { getResolvedFolderWorkspacePathStatus } from '../../project-groups/folder-workspace-path-status'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  commitWorkspaceSessionRekeys,
  peekActiveAgentSessionRecordStore
} from '../../runtime/session-tabs/chat/migrated-folder-workspace-rekey'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { resolveLocalWorkspaceRuntime } from '../execution-host/local-project-runtime-resolution'
import { getLocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import { getWorktreeRouteInputsRevision } from './local-worktree-scan-generation'
import { findProjectAtSameRealPath } from './project-realpath-identity'
import { readCurrentGitRemoteIdentity } from './repo-git-remote-identity'

export type RelocateProjectPathStore = Pick<RuntimeStore, 'getRepos'> &
  Partial<
    Pick<
      RuntimeStore,
      'getProjects' | 'getSettings' | 'updateProjectHostSetup' | 'relocateProjectPath'
    >
  >

function mapChatWorkspaceId(
  repo: Pick<Repo, 'id' | 'kind' | 'folderUpgradeGitRootPath'>,
  workspaceId: string,
  oldRoot: string,
  newRoot: string
): string | null {
  const parsed = splitWorktreeIdForFilesystem(workspaceId)
  if (!parsed || parsed.repoId !== repo.id) {
    return null
  }
  const rebasedPath = rebasePathInsideRoot(parsed.worktreePath, oldRoot, newRoot)
  if (!rebasedPath) {
    return null
  }
  const rewritten = rewriteWorktreeIdPath(workspaceId, () => rebasedPath)
  return isFolderRepo(repo) || repo.folderUpgradeGitRootPath
    ? rewritten
    : windowsDriveSeparatorKey(rewritten)
}

async function rekeyRelocatedProjectChats(
  store: RelocateProjectPathStore,
  oldRepo: Repo,
  destinationPath: string,
  movedPairs: readonly RelocatedWorktreePair[]
): Promise<readonly RelocatedWorktreePair[]> {
  const chatStore = peekActiveAgentSessionRecordStore()
  if (!chatStore || chatStore.readOnly) {
    return movedPairs
  }
  const executionHostId = getRepoExecutionHostId(oldRepo)
  const rekeyMap = new Map<string, string>()
  for (const { oldId, newId } of movedPairs) {
    rekeyMap.set(oldId, newId)
  }
  const extraPairs: RelocatedWorktreePair[] = []
  for (const record of chatStore.listRecords()) {
    if (record.location.executionHostId !== executionHostId) {
      continue
    }
    const { workspaceId } = record.location
    if (rekeyMap.has(workspaceId)) {
      continue
    }
    const mapped = mapChatWorkspaceId(oldRepo, workspaceId, oldRepo.path, destinationPath)
    if (mapped) {
      rekeyMap.set(workspaceId, mapped)
      extraPairs.push({ oldId: workspaceId, newId: mapped })
    }
  }
  if (rekeyMap.size === 0) {
    return movedPairs
  }
  const wslDistro =
    getLocalProjectWorktreeGitOptions(store, { ...oldRepo, path: destinationPath }).wslDistro ??
    null
  await commitWorkspaceSessionRekeys(
    chatStore,
    [...rekeyMap.entries()],
    (workspaceId) => ({
      executionHostId,
      wslDistro,
      workspaceId,
      workspaceKind: 'git-worktree'
    }),
    { rebaseLaunchDirectory: { fromRoot: oldRepo.path, toRoot: destinationPath } }
  )
  return extraPairs.length > 0 ? [...movedPairs, ...extraPairs] : movedPairs
}

async function assertGitDestinationMatchesRepo(
  repo: Repo,
  rawPath: string,
  destinationPath: string
): Promise<void> {
  const { isRepo, ownershipError } = await inspectGitRepoAccessAsync(destinationPath)
  if (!isRepo) {
    throw new Error(ownershipError ?? `${rawPath} is not a Git repository.`)
  }
  const gitRoot = await getGitRepoRootAsync(destinationPath)
  const realGitRoot = await realpath(gitRoot).catch(() => gitRoot)
  if (
    normalizeRuntimePathForComparison(realGitRoot) !==
    normalizeRuntimePathForComparison(destinationPath)
  ) {
    throw new Error(`${rawPath} is a subdirectory, not the top-level Git repository folder.`)
  }
  const expectedRemote = repo.gitRemoteIdentity?.canonicalKey
  if (!expectedRemote) {
    return
  }
  const probed = await readCurrentGitRemoteIdentity({ ...repo, path: destinationPath })
  const destinationRemote = probed.gitRemoteIdentity?.canonicalKey
  if (destinationRemote && destinationRemote !== expectedRemote) {
    throw new Error(
      `The chosen folder belongs to a different Git repository (${destinationRemote}) than ${repo.displayName} (${expectedRemote}).`
    )
  }
}

export async function relocateProjectPath(
  store: RelocateProjectPathStore,
  repo: Repo,
  args: ProjectHostSetupUpdateArgs,
  notifyWorktreeFolderRenamed: (repoId: string, oldId: string, newId: string) => void
): Promise<ProjectHostSetupUpdateResult | null> {
  const { path, ...otherUpdates } = args.updates
  if (path === undefined || Object.values(otherUpdates).some((value) => value !== undefined)) {
    throw new Error('Change the project location separately from other project settings.')
  }
  const trimmedPath = path.trim()
  if (!trimmedPath) {
    throw new Error('Choose an existing, accessible directory.')
  }
  const revision = getWorktreeRouteInputsRevision()
  const runtime = resolveLocalWorkspaceRuntime(store, repo, repo.path)
  if (
    !isRepoOnCatalogHost(repo) ||
    Boolean(repo.connectionId) ||
    wslDistroForPath(repo.path) ||
    runtime?.status === 'repair-required' ||
    runtime?.runtime.kind === 'wsl'
  ) {
    throw new Error(
      'Only local projects on this host can change location. SSH and WSL projects are not supported.'
    )
  }
  if (!isAbsolute(trimmedPath) || wslDistroForPath(trimmedPath)) {
    throw new Error('Choose an absolute path to a local directory.')
  }
  const destinationPath = await realpath(trimmedPath).catch(() => null)
  if (!destinationPath || wslDistroForPath(destinationPath)) {
    throw new Error(`Choose an existing, accessible directory: ${trimmedPath}`)
  }
  const others = store
    .getRepos()
    .filter(
      (other) => other.id !== repo.id && isRepoOnCatalogHost(other) && !wslDistroForPath(other.path)
    )
  const [oldRoot, oldRealPath, destination, atRealPath] = await Promise.all([
    getResolvedFolderWorkspacePathStatus({ folderPath: repo.path }, LOCAL_EXECUTION_HOST_ID),
    realpath(repo.path).catch(() => null),
    getResolvedFolderWorkspacePathStatus({ folderPath: destinationPath }, LOCAL_EXECUTION_HOST_ID),
    findProjectAtSameRealPath(others, destinationPath)
  ])
  const destinationKey = normalizeRuntimePathForComparison(destinationPath)
  const oldPointsToDestination =
    oldRealPath !== null && normalizeRuntimePathForComparison(oldRealPath) === destinationKey
  if (oldRoot.exists && !oldPointsToDestination) {
    throw new Error(`The registered project directory still exists: ${repo.path}`)
  }
  if (!oldRoot.exists && !isConfirmedStaleFolderPathStatus(oldRoot)) {
    throw new Error(`Cannot check the registered project directory: ${repo.path}`)
  }
  if (!destination.exists) {
    throw new Error(`Choose an existing, accessible directory: ${trimmedPath}`)
  }
  if (
    atRealPath ||
    others.some((other) => normalizeRuntimePathForComparison(other.path) === destinationKey)
  ) {
    throw new Error(`A project is already registered at this directory: ${trimmedPath}`)
  }
  if (!isFolderRepo(repo)) {
    await assertGitDestinationMatchesRepo(repo, trimmedPath, destinationPath)
  }
  if (revision !== getWorktreeRouteInputsRevision()) {
    throw new Error('The project catalog changed. Try again.')
  }
  assertWslMoveRepoWritable(
    { getRepo: (repoId) => store.getRepos().find((entry) => entry.id === repoId) },
    repo
  )
  if (!store.relocateProjectPath || !store.updateProjectHostSetup) {
    throw new Error('runtime_unavailable')
  }
  const oldRepoSnapshot: Repo = { ...repo }
  const movedPairs = store.relocateProjectPath(repo, destinationPath)
  let notifiedPairs: readonly RelocatedWorktreePair[] = movedPairs
  try {
    notifiedPairs = await rekeyRelocatedProjectChats(
      store,
      oldRepoSnapshot,
      destinationPath,
      movedPairs
    )
  } catch (error) {
    console.warn('[projects] could not rekey native chats after relocating project path', error)
  }
  for (const { oldId, newId } of notifiedPairs) {
    retireAtRestCommandContext(oldId)
    retireAtRestCommandContext(newId)
    notifyWorktreeFolderRenamed(repo.id, oldId, newId)
  }
  return store.updateProjectHostSetup({
    setupId: args.setupId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    updates: {}
  })
}
