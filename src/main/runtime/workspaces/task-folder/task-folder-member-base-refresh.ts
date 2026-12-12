import { resolveRemoteHeadBranchViaExec } from '../../../../shared/git/refs/git-default-base-ref'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveWorktreeAddBaseContext } from '../../../git/worktrees/creation/worktree-add'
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

export async function prepareTaskFolderMemberBaseRefresh(args: {
  repoPath: string
  taskBranch: string
  resolvedBase?: string
  hasRequestedBase: boolean
  defaultRemote?: string
}): Promise<{ checkoutBase: string; updateLocalBase: () => Promise<void> } | undefined> {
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
    const fetchedBase = remote
    return {
      checkoutBase: fetchedBase.ref,
      updateLocalBase: async () => {
        try {
          const context = await resolveWorktreeAddBaseContext(
            repoPath,
            fetchedBase.ref,
            true,
            { ...options, remoteTrackingBase: fetchedBase },
            args.taskBranch
          )
          // Only refresh an unused ref; a background merge could act on a switched checkout.
          await context.pendingLocalBaseRefRefresh
        } catch {
          // A local-base refresh can't roll back a successfully materialized TaskFolder.
        }
      }
    }
  } catch {
    // Advisory: retain the original worktree base if no safe refresh finished.
    return undefined
  }
}
