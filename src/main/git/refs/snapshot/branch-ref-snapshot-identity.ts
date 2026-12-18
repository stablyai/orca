import { realpath, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { resolveGitCommonDirectory } from '../../../../shared/git/metadata/git-common-directory'
import {
  resolveGitPathValue,
  resolveWorktreeHostPath
} from '../../../../shared/git/metadata/git-metadata-path'
import { gitRepositoryPathKey } from '../../../../shared/git/metadata/git-repository-path-key'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitReadOptionsForWorktree } from '../../command-runner/git-runtime-options'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import { prepareWslLinkedWorktreeGitRouting } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'
import {
  blockedWslDistroForPath,
  wslStopTripwireForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { LocalGitExecOptions } from '../resolution/repo-default-base-ref'
import { resolveGitDir } from '../../source-control/resolve-git-dir'

export type BranchSnapshotGitOptions = LocalGitExecOptions & { requireCheckoutRoot?: boolean }

export type BranchSnapshotIdentity = {
  key: string
  commonDir: string
  gitDir: string
  checkoutKey: string
  cwd: string
  git: BranchSnapshotGitOptions
}

export async function resolveBranchSnapshotIdentity(
  cwd: string,
  git: BranchSnapshotGitOptions
): Promise<BranchSnapshotIdentity | null> {
  const routed = routeLocalGitOptions({ cwd, ...git })
  if (await blockedWslDistroForPath(cwd, routed.wslDistro)) {
    throw new Error('The project Git runtime is not running')
  }
  // Each step below touches a WSL project's share: once its distro may have stopped (`wsl -t`
  // mid-read), the next touch would boot it again, so the read stops instead.
  const unlessStopped = wslStopTripwireForPath(cwd, routed.wslDistro)
  const touch = <T>(read: () => Promise<T>): Promise<T> => {
    unlessStopped()
    return read()
  }
  const distro = (await touch(() => prepareWslLinkedWorktreeGitRouting(cwd, routed.wslDistro)))
    ? null
    : wslDistroForCommand(cwd, routed.wslDistro)
  const runtime = distro ? `wsl:${distro.toLowerCase()}` : 'host'
  let hostRoot = await touch(() => realpath(resolveWorktreeHostPath(cwd, routed) ?? cwd))
  // Up to three touches each: the tripwire runs before every one.
  const adminRead = { ...routed, beforeTouch: unlessStopped }
  let commonDir = await touch(() => resolveGitCommonDirectory(hostRoot, adminRead))
  if (git.requireCheckoutRoot && (!commonDir || commonDir === hostRoot)) {
    return null
  }
  while (!commonDir) {
    const parent = dirname(hostRoot)
    if (parent === hostRoot) {
      return null
    }
    hostRoot = parent
    commonDir = await touch(() => resolveGitCommonDirectory(parent, adminRead))
  }
  const foundCommonDir = commonDir
  const foundRoot = hostRoot
  const physicalCommonDir = await touch(() => realpath(foundCommonDir))
  const commonStat = await touch(() => stat(physicalCommonDir, { bigint: true }))
  const checkoutGitDir = await touch(() => resolveGitDir(foundRoot, routed))
  const gitDir = await touch(() => stat(checkoutGitDir)).then(
    (entry) => (entry.isDirectory() ? checkoutGitDir : foundCommonDir),
    () => foundCommonDir
  )
  const physicalGitDir = await touch(() => realpath(gitDir))
  const checkoutStat = await touch(() => stat(physicalGitDir, { bigint: true }))
  // A member must not reuse an in-flight read that allows Git to discover a parent.
  const scope = git.requireCheckoutRoot ? 'checkout:' : ''
  return {
    key: `${scope}${runtime}\0${gitRepositoryPathKey(physicalCommonDir)}\0${commonStat.dev}:${commonStat.ino}:${commonStat.birthtimeNs}`,
    commonDir: physicalCommonDir,
    gitDir: physicalGitDir,
    checkoutKey: `${gitRepositoryPathKey(physicalGitDir)}\0${checkoutStat.dev}:${checkoutStat.ino}:${checkoutStat.birthtimeNs}`,
    cwd,
    git: routed
  }
}

// Explicit --git-dir pins the later reads to this member but bypasses Git's ownership check.
// Discover without it on every member request, including hits on a warm shared snapshot.
export async function verifyMemberCheckout(
  { cwd, git, gitDir, commonDir }: BranchSnapshotIdentity,
  unlessStopped: () => void
): Promise<void> {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_COMMON_DIR) {
    throw new Error('Cannot verify the project checkout with Git directory overrides')
  }
  unlessStopped()
  const { stdout } = await gitExecFileAsync(
    [
      '-c',
      'core.fsmonitor=false',
      'rev-parse',
      '--show-prefix',
      '--git-dir',
      '--git-common-dir',
      '--is-inside-work-tree'
    ],
    { ...gitReadOptionsForWorktree(cwd, git), timeout: 5000, maxBuffer: 64 * 1024 }
  )
  const lines = stdout.replace(/\r?\n$/, '').split(/\r?\n/)
  const [prefix, discoveredGit, discoveredCommon, inside] = lines
  if (lines.length !== 4 || prefix !== '' || inside !== 'true') {
    throw new Error('The project member must be a checkout root')
  }
  const root = resolveWorktreeHostPath(cwd, git) ?? cwd
  for (const [reported, expected] of [
    [discoveredGit, gitDir],
    [discoveredCommon, commonDir]
  ]) {
    const path = resolveGitPathValue(root, reported, git)
    unlessStopped()
    if (!path || gitRepositoryPathKey(await realpath(path)) !== gitRepositoryPathKey(expected)) {
      throw new Error('Git discovered a different project checkout')
    }
  }
}
