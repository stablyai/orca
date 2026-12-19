import { realpath, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  resolveGitAdminDirectories,
  resolveGitCommonDirectory
} from '../../../../shared/git/metadata/git-common-directory'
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
import { readCheckoutStamp, type CheckoutStamp } from './branch-ref-snapshot-checkout-stamp'

export type BranchSnapshotGitOptions = LocalGitExecOptions & { requireCheckoutRoot?: boolean }

export type BranchSnapshotIdentity = {
  key: string
  commonDir: string
  gitDir: string
  checkoutKey: string
  checkoutStamp?: CheckoutStamp
  memberGitDirMtime?: bigint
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
  // A linked checkout can name an admin directory containing an embedded newline.
  const member = git.requireCheckoutRoot
    ? await touch(() =>
        resolveGitAdminDirectories(hostRoot, {
          ...adminRead,
          parseMarker: (raw) => (raw.startsWith('gitdir: ') ? raw.slice('gitdir: '.length) : null)
        })
      )
    : null
  let commonDir = git.requireCheckoutRoot
    ? member?.commonDir
    : await touch(() => resolveGitCommonDirectory(hostRoot, adminRead))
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
  const checkoutGitDir = member?.gitDir ?? (await touch(() => resolveGitDir(foundRoot, readRoute)))
  const gitDir = await touch(() => stat(checkoutGitDir)).then(
    (entry) => (entry.isDirectory() ? checkoutGitDir : foundCommonDir),
    () => foundCommonDir
  )
  const physicalGitDir = await touch(() => realpath(gitDir))
  const checkoutStat = await touch(() => stat(physicalGitDir, { bigint: true }))
  let scope = ''
  let checkoutStamp: CheckoutStamp | undefined
  if (git.requireCheckoutRoot) {
    const root = await touch(() => stat(foundRoot, { bigint: true }))
    scope = `checkout:${gitRepositoryPathKey(foundRoot)}\0${root.dev}:${root.ino}:${root.birthtimeNs}\0`
    checkoutStamp = await readCheckoutStamp(foundRoot, gitDir, foundCommonDir, unlessStopped)
  }
  return {
    key: `${scope}${runtime}\0${gitRepositoryPathKey(physicalCommonDir)}\0${commonStat.dev}:${commonStat.ino}:${commonStat.birthtimeNs}`,
    commonDir: physicalCommonDir,
    gitDir: physicalGitDir,
    checkoutKey: `${gitRepositoryPathKey(physicalGitDir)}\0${checkoutStat.dev}:${checkoutStat.ino}:${checkoutStat.birthtimeNs}`,
    checkoutStamp,
    memberGitDirMtime: checkoutStamp ? checkoutStat.mtimeNs : undefined,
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
  const revParse = async (...fields: string[]): Promise<string> => {
    unlessStopped()
    const { stdout } = await gitExecFileAsync(
      ['-c', 'core.fsmonitor=false', 'rev-parse', ...fields],
      {
        ...snapshotCommandOptions(cwd, git),
        preferWslDirectGit: true,
        timeout: 5000,
        maxBuffer: 64 * 1024
      }
    )
    return stdout.replace(/\r?\n$/, '')
  }
  const output = await revParse(
    '--show-prefix',
    '--is-inside-work-tree',
    '--git-dir',
    '--git-common-dir'
  )
  const [prefix, inside, ...paths] = output.split(/\r?\n/)
  if (prefix !== '' || inside !== 'true' || paths.length < 2) {
    throw new Error('The project member must be a checkout root')
  }
  // rev-parse has no NUL separator for path fields. Only ambiguous output needs extra calls.
  const [discoveredGit, discoveredCommon] =
    paths.length === 2 ? paths : [await revParse('--git-dir'), await revParse('--git-common-dir')]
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
