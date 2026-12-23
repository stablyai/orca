import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { canQueryRemoteBranchName } from '../../git/refs/resolution/branch-conflict-ref-probes'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import { probeLocalExactCommitRef } from '../../git/worktrees/creation/worktree-base-ref-probe'

async function standardFetchMapping(cwd: string, options: LocalGitExecOptions): Promise<boolean> {
  // Porcelain identifies the destination only. A custom mapping could put a different branch there.
  const { stdout } = await gitExecFileAsync(['config', '--get-all', 'remote.origin.fetch'], {
    cwd,
    ...options
  })
  return stdout.trim() === '+refs/heads/*:refs/remotes/origin/*'
}

export async function canReportOriginBase(
  cwd: string,
  branch: string,
  options: LocalGitExecOptions
): Promise<boolean> {
  if (
    branch === 'HEAD' ||
    !canQueryRemoteBranchName(branch) ||
    branch.startsWith('refs/') ||
    isFullGitObjectId(branch)
  ) {
    return false
  }
  try {
    const { stdout } = await gitExecFileAsync(['--version'], { cwd, ...options })
    const version = /^git version (\d+)\.(\d+)/.exec(stdout)
    if (!version || Number(version[1]) < 2 || (version[1] === '2' && Number(version[2]) < 41)) {
      return false
    }
    return await standardFetchMapping(cwd, options)
  } catch {
    return false
  }
}

export async function confirmedOriginBase(
  cwd: string,
  branch: string,
  output: string,
  options: LocalGitExecOptions
): Promise<boolean> {
  const ref = `refs/remotes/origin/${branch}`
  for (const line of output.split(/\r?\n/)) {
    // --verbose includes unchanged refs (=), alongside fast-forwards, forced updates and new refs.
    const match = /^[ =+*] [0-9a-f]+ ([0-9a-f]+) (\S+)$/.exec(line)
    if (match?.[2] !== ref || !isFullGitObjectId(match[1])) {
      continue
    }
    const probe = await probeLocalExactCommitRef(cwd, ref, options)
    return (
      probe.status === 'present' &&
      probe.oid === match[1] &&
      (await standardFetchMapping(cwd, options).catch(() => false))
    )
  }
  return false
}
