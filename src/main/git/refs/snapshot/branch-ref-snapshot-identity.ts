import { realpath, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { resolveGitCommonDirectory } from '../../../../shared/git/metadata/git-common-directory'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { gitRepositoryPathKey } from '../../../../shared/git/metadata/git-repository-path-key'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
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
