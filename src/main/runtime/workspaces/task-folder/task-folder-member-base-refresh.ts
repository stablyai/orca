import { resolveRemoteHeadBranchViaExec } from '../../../../shared/git/refs/git-default-base-ref'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveRemoteTrackingBase } from '../../repositories/remote-tracking-base-resolution'
import { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import { runTaskFolderGit } from './task-folder-git'

const remoteFetches = new RuntimeRemoteFetchController()

async function inferredRemoteBase(repoPath: string, remote: string): Promise<string | undefined> {
  const prefix = `refs/remotes/${remote}/`
  const branch = await resolveRemoteHeadBranchViaExec(
    async (argv) => ({ stdout: await runTaskFolderGit(repoPath, argv) }),
    remote
  )
  if (branch) {
    return `${prefix}${branch}`
  }
  // Older clones may not record the remote's symbolic HEAD; match the standard default refs only.
  for (const name of ['main', 'master']) {
    const ref = `${prefix}${name}`
    try {
      await runTaskFolderGit(repoPath, ['show-ref', '--verify', '--quiet', ref])
      return ref
    } catch {
      // The clone does not have this remote-tracking ref.
    }
  }
  return undefined
}

export async function refreshInferredTaskFolderBase(repoPath: string): Promise<string | undefined> {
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
    await runTaskFolderGit(repoPath, ['merge-base', '--is-ancestor', 'HEAD', refreshedCommit])
    return refreshedCommit
  } catch {
    // Inference is advisory; keep the original local HEAD when no refresh succeeds.
    return undefined
  }
}
