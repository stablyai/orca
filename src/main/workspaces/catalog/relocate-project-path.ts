import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { PendingProjectChatRelocation, Repo } from '../../../shared/repository/repo-types'
import type {
  ProjectHostSetupUpdateArgs,
  ProjectHostSetupUpdateResult
} from '../../../shared/project/project-types'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isConfirmedStaleFolderPathStatus } from '../../../shared/folder-workspaces/folder-workspace-path-status'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { deriveGitRemoteIdentity } from '../../../shared/git/remotes/git-remote-identity'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  getGitRepoRootAsync,
  inspectGitRepoAccessAsync
} from '../../git/repositories/discovery/repo-detection'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { getResolvedFolderWorkspacePathStatus } from '../../project-groups/folder-workspace-path-status'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { resolveLocalWorkspaceRuntime } from '../execution-host/local-project-runtime-resolution'
import { getWorktreeRouteInputsRevision } from './local-worktree-scan-generation'
import { findProjectAtSameRealPath } from './project-realpath-identity'
import { runGitProbeOnHost } from './repo-git-remote-identity'

import {
  finishProjectChatRelocation,
  withProjectRelocation,
  type NotifyRename,
  type RelocateProjectPathStore
} from './relocated-project-chat-recovery'

export type { RelocateProjectPathStore }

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
  const probe = await runGitProbeOnHost(
    ['remote', '-v'],
    destinationPath,
    LOCAL_EXECUTION_HOST_ID
  ).catch(() => null)
  const destinationRemote = probe && deriveGitRemoteIdentity(probe.stdout)?.canonicalKey
  if (!destinationRemote) {
    throw new Error('The chosen folder could not be verified against the registered Git remote.')
  }
  if (destinationRemote !== expectedRemote) {
    throw new Error(
      `The chosen folder belongs to a different Git repository (${destinationRemote}) than ${repo.displayName} (${expectedRemote}).`
    )
  }
}

export function relocateProjectPath(
  store: RelocateProjectPathStore,
  repo: Repo,
  args: ProjectHostSetupUpdateArgs,
  notifyWorktreeFolderRenamed: NotifyRename,
  prepareChats?: () => Promise<void>
): Promise<ProjectHostSetupUpdateResult | null> {
  return withProjectRelocation(store, repo, () =>
    relocateUnlocked(store, repo, args, notifyWorktreeFolderRenamed, prepareChats)
  )
}

async function relocateUnlocked(
  store: RelocateProjectPathStore,
  repo: Repo,
  args: ProjectHostSetupUpdateArgs,
  notifyWorktreeFolderRenamed: NotifyRename,
  prepareChats?: () => Promise<void>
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
  if (
    !store.relocateProjectPath ||
    !store.updateProjectHostSetup ||
    !store.setPendingProjectChatRelocation ||
    !store.flushPendingOrThrowAsync
  ) {
    throw new Error('runtime_unavailable')
  }
  const finish = async (pending: PendingProjectChatRelocation) => {
    try {
      await finishProjectChatRelocation(
        store,
        { ...repo, path: pending.toRoot },
        pending,
        notifyWorktreeFolderRenamed
      )
    } catch (error) {
      throw new Error(
        'Project chat migration is incomplete. Select the same folder again to retry.',
        { cause: error }
      )
    }
  }
  if (repo.pendingChatRelocation) {
    if (
      normalizeRuntimePathForComparison(repo.pendingChatRelocation.toRoot) !==
      normalizeRuntimePathForComparison(destinationPath)
    ) {
      throw new Error('Finish native chat migration to the previous destination first.')
    }
    await prepareChats?.()
    await finish(repo.pendingChatRelocation)
    return store.updateProjectHostSetup({
      setupId: args.setupId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      updates: {}
    })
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
  await prepareChats?.()
  if (revision !== getWorktreeRouteInputsRevision()) {
    throw new Error('The project catalog changed. Try again.')
  }
  assertWslMoveRepoWritable(
    { getRepo: (repoId) => store.getRepos().find((entry) => entry.id === repoId) },
    repo
  )
  const fromRoot = repo.path
  const pairs = store.relocateProjectPath(repo, destinationPath)
  await finish({ fromRoot, toRoot: destinationPath, pairs })
  return store.updateProjectHostSetup({
    setupId: args.setupId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    updates: {}
  })
}
