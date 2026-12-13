import { resolveRemoteHeadBranchViaExec } from '../../../../shared/git/refs/git-default-base-ref'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveRemoteTrackingBase } from '../../repositories/remote-tracking-base-resolution'
import { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import { assertSafeGitArg, runTaskFolderGit } from './task-folder-git'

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
    if (await runTaskFolderGit(repoPath, ['show-ref', '--verify', ref]).catch(() => '')) {
      return ref
    }
  }
  return undefined
}

export async function refreshTaskFolderMemberBase(args: {
  repoPath: string
  resolvedBase?: string
  hasRequestedBase: boolean
  defaultRemote?: string
}): Promise<string | undefined> {
  const { repoPath, resolvedBase } = args
  const wslDistro = parseWslUncPath(repoPath)?.distro
  const options = wslDistro ? { wslDistro } : {}
  try {
    let selected: string | undefined
    if (resolvedBase) {
      // A slash-named local ref is not authority to fetch its lookalike from a remote.
      selected = await runTaskFolderGit(repoPath, [
        'rev-parse',
        '--symbolic-full-name',
        '--verify',
        '--end-of-options',
        resolvedBase
      ])
    } else if (!args.hasRequestedBase) {
      selected = await inferredRemoteBase(
        repoPath,
        assertSafeGitArg(args.defaultRemote ?? 'origin', 'remote')
      )
    }
    if (!selected?.startsWith('refs/remotes/')) {
      return undefined
    }
    let remote = await resolveRemoteTrackingBase(repoPath, selected, options)
    if (remote?.branch === 'HEAD') {
      const target = await resolveRemoteHeadBranchViaExec(
        async (argv) => ({ stdout: await runTaskFolderGit(repoPath, argv) }),
        remote.remote
      )
      remote = target
        ? await resolveRemoteTrackingBase(
            repoPath,
            `refs/remotes/${remote.remote}/${target}`,
            options
          )
        : null
    }
    if (
      !remote ||
      !(await remoteFetches.getOrStartRemoteTrackingBaseRefresh(repoPath, remote, options)).ok
    ) {
      return undefined
    }
    // A shell can check out a local base at any time; only refresh the task's start point.
    return remote.ref
  } catch {
    // Advisory: retain the original worktree base if no safe refresh finished.
    return undefined
  }
}
