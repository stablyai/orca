import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import {
  AgentSessionRefusalError,
  isAgentSessionRefusalError
} from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  ProjectHostSetupUpdateArgs,
  ProjectHostSetupUpdateResult
} from '../../../shared/project/project-types'
import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import { isConfirmedStaleFolderPathStatus } from '../../../shared/folder-workspaces/folder-workspace-path-status'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { getResolvedFolderWorkspacePathStatus } from '../../project-groups/folder-workspace-path-status'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { resolveLocalWorkspaceRuntime } from '../execution-host/local-project-runtime-resolution'
import { getWorktreeRouteInputsRevision } from './local-worktree-scan-generation'
import { findProjectAtSameRealPath } from './project-realpath-identity'

export type FolderProjectRelocationRuntime = Pick<
  OrcaRuntimeService,
  'assertAgentSessionStoreWritable' | 'isProjectStartingPanes' | 'followRelocatedFolderProject'
>

export async function relocateFolderProject(
  store: RuntimeStore,
  repo: Repo,
  args: ProjectHostSetupUpdateArgs,
  runtime: FolderProjectRelocationRuntime
): Promise<ProjectHostSetupUpdateResult | null> {
  const { path, ...otherUpdates } = args.updates
  if (path === undefined || Object.values(otherUpdates).some((value) => value !== undefined)) {
    throw new Error('Change the folder location separately from other project settings.')
  }
  const revision = getWorktreeRouteInputsRevision()
  const projectRuntime = resolveLocalWorkspaceRuntime(store, repo, repo.path)
  if (
    !isFolderRepo(repo) ||
    !isRepoOnCatalogHost(repo) ||
    wslDistroForPath(repo.path) ||
    projectRuntime?.status === 'repair-required' ||
    projectRuntime?.runtime.kind === 'wsl'
  ) {
    throw new Error(
      'Only local folder projects can change location. Git, SSH and WSL projects are not supported.'
    )
  }
  if (!isAbsolute(path) || wslDistroForPath(path)) {
    throw new Error('Choose an absolute path to a local directory.')
  }
  const destinationPath = await realpath(path).catch(() => null)
  if (!destinationPath) {
    throw new Error(`Choose an existing, accessible directory: ${path}`)
  }
  if (wslDistroForPath(destinationPath)) {
    throw new Error('Choose an absolute path to a local directory.')
  }
  const others = store
    .getRepos()
    .filter(
      (other) => other.id !== repo.id && isRepoOnCatalogHost(other) && !wslDistroForPath(other.path)
    )
  const [oldRoot, destination, atRealPath] = await Promise.all([
    getResolvedFolderWorkspacePathStatus({ folderPath: repo.path }, 'local'),
    getResolvedFolderWorkspacePathStatus({ folderPath: destinationPath }, 'local'),
    findProjectAtSameRealPath(others, destinationPath)
  ])
  if (oldRoot.exists) {
    throw new Error(`The registered project directory still exists: ${repo.path}`)
  }
  if (!isConfirmedStaleFolderPathStatus(oldRoot)) {
    throw new Error(`Cannot check the registered project directory: ${repo.path}`)
  }
  if (!destination.exists) {
    throw new Error(`Choose an existing, accessible directory: ${path}`)
  }
  const pathKey = normalizeRuntimePathForComparison(destinationPath)
  if (
    atRealPath ||
    others.some((other) => normalizeRuntimePathForComparison(other.path) === pathKey)
  ) {
    throw new Error(`A project is already registered at this directory: ${path}`)
  }
  await runtime.assertAgentSessionStoreWritable(repo.id).catch(rethrowForLocate)
  if (revision !== getWorktreeRouteInputsRevision()) {
    throw new Error('The project catalog changed. Try again.')
  }
  if (runtime.isProjectStartingPanes(repo.id)) {
    throw new Error('A terminal in this project is starting or restarting. Try again.')
  }
  assertWslMoveRepoWritable(store, repo)
  if (!store.relocateFolderProject || !store.updateProjectHostSetup) {
    throw new Error('runtime_unavailable')
  }
  const moves = store.relocateFolderProject(repo, destinationPath)
  await runtime.followRelocatedFolderProject(
    repo.id,
    moves.map(({ oldId, newId }) => [oldId, newId])
  )
  return store.updateProjectHostSetup({ setupId: args.setupId, hostId: 'local', updates: {} })
}

function rethrowForLocate(error: unknown): never {
  if (!isAgentSessionRefusalError(error)) {
    throw error
  }
  const { details, message } = error.refusal
  const reason =
    details?.reason === 'journalCorrupt' ? 'The saved chat history cannot be read.' : message
  throw Object.assign(new AgentSessionRefusalError(error.refusal, { cause: error }), {
    message: `Cannot change the folder location because saved chats might not move with it. ${reason}`
  })
}
