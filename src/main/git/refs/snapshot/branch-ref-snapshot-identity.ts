import { lstat, realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { resolveGitCommonDirectory } from '../../../../shared/git/metadata/git-common-directory'
import {
  resolveGitPathValue,
  resolveWorktreeHostPath
} from '../../../../shared/git/metadata/git-metadata-path'
import { gitRepositoryPathKey } from '../../../../shared/git/metadata/git-repository-path-key'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitOptionsForWorktree } from '../../command-runner/git-runtime-options'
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
  checkoutStamp?: string
  cwd: string
  git: BranchSnapshotGitOptions
}

export async function resolveBranchSnapshotIdentity(
  cwd: string,
  git: BranchSnapshotGitOptions
): Promise<BranchSnapshotIdentity | null> {
  const routed = routeLocalGitOptions({ ...git, cwd })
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
  let hostRoot = await touch(() => realpath(resolveWorktreeHostPath(cwd, routed) ?? cwd))
  // Use one physical path for discovery, capture, remote names, and validation even if a link moves.
  const readCwd = git.requireCheckoutRoot ? hostRoot : cwd
  const readRoute = readCwd === cwd ? routed : routeLocalGitOptions({ ...routed, cwd: readCwd })
  const guest = wslDistroForCommand(readCwd, readRoute.wslDistro)
  if (
    readCwd !== cwd &&
    guest?.toLowerCase() !== wslDistroForCommand(cwd, routed.wslDistro)?.toLowerCase()
  ) {
    throw new Error('The project member resolves to another Git runtime')
  }
  const distro = (await touch(() =>
    prepareWslLinkedWorktreeGitRouting(readCwd, readRoute.wslDistro)
  ))
    ? null
    : guest
  const runtime = distro ? `wsl:${distro.toLowerCase()}` : 'host'
  // Up to three touches each: the tripwire runs before every one.
  const adminRead = { ...readRoute, beforeTouch: unlessStopped }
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
  const checkoutGitDir = await touch(() => resolveGitDir(foundRoot, readRoute))
  const gitDir = await touch(() => stat(checkoutGitDir)).then(
    (entry) => (entry.isDirectory() ? checkoutGitDir : foundCommonDir),
    () => foundCommonDir
  )
  const physicalGitDir = await touch(() => realpath(gitDir))
  const checkoutStat = await touch(() => stat(physicalGitDir, { bigint: true }))
  let scope = ''
  let checkoutStamp: string | undefined
  if (git.requireCheckoutRoot) {
    const root = await touch(() => stat(foundRoot, { bigint: true }))
    const marker = await touch(() => lstat(join(foundRoot, '.git'), { bigint: true }))
    scope = `checkout:${gitRepositoryPathKey(foundRoot)}\0${root.dev}:${root.ino}:${root.birthtimeNs}\0`
    // A swap and restore can leave the same Git directories at both ends of a capture.
    checkoutStamp = `${checkoutStat.ctimeNs}:${root.ctimeNs}:${root.mtimeNs}:${marker.dev}:${marker.ino}:${marker.ctimeNs}:${marker.mtimeNs}`
  }
  return {
    key: `${scope}${runtime}\0${gitRepositoryPathKey(physicalCommonDir)}\0${commonStat.dev}:${commonStat.ino}:${commonStat.birthtimeNs}`,
    commonDir: physicalCommonDir,
    gitDir: physicalGitDir,
    checkoutKey: `${gitRepositoryPathKey(physicalGitDir)}\0${checkoutStat.dev}:${checkoutStat.ino}:${checkoutStat.birthtimeNs}`,
    checkoutStamp,
    cwd: readCwd,
    git: readRoute
  }
}

// Keep normal Git discovery (and its ownership checks) on every child, but never let a
// missing or replaced .git fall through to the enclosing repository.
export function snapshotCommandOptions(cwd: string, git: BranchSnapshotGitOptions) {
  const options = gitOptionsForWorktree(cwd, git)
  if (!git.requireCheckoutRoot) {
    return options
  }
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|COMMON_DIR|WORK_TREE|CEILING_DIRECTORIES)$/i.test(key)) {
      delete env[key]
    }
  }
  env.GIT_CEILING_DIRECTORIES = dirname(cwd)
  return { ...options, env, checkoutRootOnly: true as const }
}

// Check the checkout even for hits on a warm shared snapshot.
export async function verifyMemberCheckout(
  { cwd, git, gitDir, commonDir }: BranchSnapshotIdentity,
  unlessStopped: () => void
): Promise<void> {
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
    {
      ...snapshotCommandOptions(cwd, git),
      preferWslDirectGit: true,
      timeout: 5000,
      maxBuffer: 64 * 1024
    }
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
