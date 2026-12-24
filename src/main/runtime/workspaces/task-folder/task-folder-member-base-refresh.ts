import { sourceRefForTarget } from '../../../../shared/git/branches/git-branch-cleanup-fetch'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveRemoteTrackingBase } from '../../repositories/remote-tracking-base-resolution'
import { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import { runTaskFolderGit } from './task-folder-git'

const remoteFetches = new RuntimeRemoteFetchController()

async function inferredRemoteBase(repoPath: string, remote: string): Promise<string | undefined> {
  const advertised = await runTaskFolderGit(
    repoPath,
    ['ls-remote', '--symref', '--', remote, 'HEAD'],
    30_000
  )
  for (const line of advertised.split(/\r?\n/)) {
    const match = /^ref:\s+refs\/heads\/(.+?)\s+HEAD$/.exec(line.trim())
    if (match?.[1]) {
      return `refs/remotes/${remote}/${match[1]}`
    }
  }
  return undefined
}

async function ownsInferredTrackingRef(
  repoPath: string,
  remote: string,
  branch: string,
  ref: string
): Promise<boolean> {
  const refspecs = (
    await runTaskFolderGit(repoPath, ['config', '--get-all', `remote.${remote}.fetch`])
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return sourceRefForTarget(refspecs, ref) === `refs/heads/${branch}`
}

export async function refreshInferredTaskFolderBase(
  repoPath: string,
  startingCommit: string
): Promise<string | undefined> {
  const wslDistro = parseWslUncPath(repoPath)?.distro
  const options = wslDistro ? { wslDistro } : {}
  try {
    const selected = await inferredRemoteBase(repoPath, 'origin')
    if (!selected) {
      return undefined
    }
    const remote = await resolveRemoteTrackingBase(repoPath, selected, options)
    if (
      !remote ||
      remote.remote !== 'origin' ||
      remote.branch === 'HEAD' ||
      !(await ownsInferredTrackingRef(repoPath, remote.remote, remote.branch, remote.ref)) ||
      !(
        await remoteFetches.getOrStartRemoteTrackingBaseRefresh(
          repoPath,
          remote,
          options,
          'hold-only'
        )
      ).ok
    ) {
      return undefined
    }
    const refreshedCommit = await runTaskFolderGit(repoPath, [
      'rev-parse',
      '--verify',
      `${remote.ref}^{commit}`
    ])
    await runTaskFolderGit(repoPath, [
      'merge-base',
      '--is-ancestor',
      startingCommit,
      refreshedCommit
    ])
    return refreshedCommit
  } catch {
    // Inference is advisory; keep the original local HEAD when no refresh succeeds.
    return undefined
  }
}
