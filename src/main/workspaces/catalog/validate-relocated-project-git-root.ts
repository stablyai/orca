import { realpath } from 'node:fs/promises'
import type { Repo } from '../../../shared/repository/repo-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { deriveGitRemoteIdentity } from '../../../shared/git/remotes/git-remote-identity'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import {
  readGitPathOutput,
  readGitWorktreeRootCommands,
  runGitRepoCommands
} from '../../git/repositories/discovery/repo-detection-command'
import { runGitProbeOnHost } from './repo-git-remote-identity'

export async function assertGitDestinationMatchesRepo(
  repo: Repo,
  rawPath: string,
  destinationPath: string
): Promise<void> {
  const worktreeRoot = await runGitRepoCommands(readGitWorktreeRootCommands(destinationPath)).catch(
    (error: unknown) => {
      const { stderr } = extractExecError(error)
      if (stderr.includes('git config --global --add safe.directory')) {
        throw new Error(`Git refused to open ${rawPath} because its ownership is not trusted.`, {
          cause: error
        })
      }
      return null
    }
  )
  // Fail closed on Git probe errors; a .git marker is not proof for a relocation.
  const bare = worktreeRoot
    ? null
    : await runGitProbeOnHost(
        ['rev-parse', '--is-bare-repository', '--absolute-git-dir'],
        destinationPath,
        LOCAL_EXECUTION_HOST_ID,
        { hostGit: true }
      ).catch(() => null)
  const bareRootPrefix = 'true\n'
  const gitRoot =
    worktreeRoot ??
    (bare?.stdout.startsWith(bareRootPrefix)
      ? readGitPathOutput(bare.stdout.slice(bareRootPrefix.length))
      : null)
  if (!gitRoot) {
    throw new Error(`${rawPath} is not a Git repository.`)
  }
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
