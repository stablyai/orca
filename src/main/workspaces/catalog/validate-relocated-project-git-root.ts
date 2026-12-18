import { realpath } from 'node:fs/promises'
import type { Repo } from '../../../shared/repository/repo-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { deriveGitRemoteIdentity } from '../../../shared/git/remotes/git-remote-identity'
import {
  getGitRepoRootAsync,
  inspectGitRepoAccessAsync
} from '../../git/repositories/discovery/repo-detection'
import { runGitProbeOnHost } from './repo-git-remote-identity'

export async function assertGitDestinationMatchesRepo(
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
