import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { CLIENT_REMOVAL_HOME } from './worktree-removal-home-guard'
import {
  differentCheckoutAtPathError,
  unconfirmedCheckoutAtPathError
} from '../../../shared/worktree/removal/removal'
import {
  isAcceptedMarkerStillPresent,
  type AcceptedCheckoutGuard
} from './worktree-removal-gitdir-identity'
import { getRegisteredDeletableWorktree } from './worktree-removal-safety'
import { readRepoCommonDirFromGit } from '../../git/worktrees/catalog/worktree-list-reader'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { resolveGitCommonDirectory } from '../../../shared/git/metadata/git-common-directory'
import { doesLinkedWorktreeAdminMatchPath } from '../../../shared/git/worktrees/git-worktree-admin'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import {
  hasWslMissingPathStderr,
  isWslExitCode,
  runWslWorktreeAdminScript,
  type CheckoutMarkerState,
  type LocalWorktreeFilesystemOptions
} from './local-worktree-filesystem'
import {
  parseWslCheckoutMarkerOutput,
  WSL_MARKER_READ_EXIT_1,
  WSL_MARKER_READ_EXIT_OTHER,
  wslUnlockedWorktreeScript
} from './wsl-worktree-marker-script'

export type WorktreeLockProbe =
  | { status: 'locked' }
  | { status: 'unlocked'; marker?: CheckoutMarkerState }
  | { status: 'unknown' }

type WslWorktreeLockProbeResult = WorktreeLockProbe | { status: 'resolve-common' }

function hasUnlockedMarkerPrefix(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('stdoutPrefix' in error)) {
    return false
  }
  return typeof error.stdoutPrefix === 'string' && /^unlocked\r?\n/.test(error.stdoutPrefix)
}

async function probeWslWorktreeAdminLock(
  distro: string,
  paths: string[],
  gitdir: string,
  options: { includeMarker?: boolean; recognizeAnnexLink?: boolean }
): Promise<WslWorktreeLockProbeResult> {
  let stdout: string
  try {
    stdout = await runWslWorktreeAdminScript(distro, paths, (root, checkout, common) =>
      wslUnlockedWorktreeScript(root, checkout, gitdir, common, options)
    )
  } catch (error) {
    if (options.includeMarker && hasUnlockedMarkerPrefix(error)) {
      if (isWslExitCode(error, WSL_MARKER_READ_EXIT_1) && hasWslMissingPathStderr(error)) {
        return { status: 'unlocked', marker: { kind: 'absent' } }
      }
      if (
        isWslExitCode(error, WSL_MARKER_READ_EXIT_1) ||
        isWslExitCode(error, WSL_MARKER_READ_EXIT_OTHER)
      ) {
        throw error
      }
    }
    return { status: 'unknown' }
  }
  const newline = stdout.indexOf('\n')
  const firstLine = (newline === -1 ? stdout : stdout.slice(0, newline)).replace(/\r$/, '')
  if (firstLine === 'resolve-common') {
    return { status: 'resolve-common' }
  }
  if (firstLine === 'locked') {
    return { status: 'locked' }
  }
  if (firstLine !== 'unlocked') {
    return { status: 'unknown' }
  }
  if (!options.includeMarker) {
    return { status: 'unlocked' }
  }
  const rest = newline === -1 ? '' : stdout.slice(newline + 1)
  return { status: 'unlocked', marker: parseWslCheckoutMarkerOutput(rest) }
}

export function assertAcceptedMarkerPresent(
  worktreePath: string,
  current: CheckoutMarkerState,
  expectedMarker: string | undefined
): void {
  if (
    expectedMarker === undefined ||
    current.kind !== 'file' ||
    current.identity !== expectedMarker
  ) {
    throw differentCheckoutAtPathError(worktreePath)
  }
}

export async function refreshRemovalRegistration(
  repo: Repo,
  path: string,
  options?: LocalWorktreeFilesystemOptions
): Promise<GitWorktreeInfo> {
  const rows = await listWorktreesStrict(repo.path, options)
  return getRegisteredDeletableWorktree(repo.path, path, rows, CLIENT_REMOVAL_HOME)
}

/** Status and watcher acquisition can outlive the lock or even the accepted checkout. */
export async function checkRegistrationBeforeTeardown(
  repo: Repo,
  checkout: GitWorktreeInfo,
  guard: AcceptedCheckoutGuard,
  options: LocalWorktreeFilesystemOptions
): Promise<GitWorktreeInfo> {
  const probe = await probeWorktreeLock(repo, checkout, guard.gitdir, options)
  if (probe.status === 'locked') {
    // The extra listing supplies the reason. Its failure cannot undo a confirmed lock.
    const current = await refreshRemovalRegistration(repo, checkout.path, options).catch(
      () => checkout
    )
    return { ...current, locked: true }
  }
  if (probe.status === 'unknown') {
    const current = await refreshRemovalRegistration(repo, checkout.path, options)
    if (current.locked) {
      return current
    }
    if (guard.gitdir !== undefined) {
      throw unconfirmedCheckoutAtPathError(checkout.path)
    }
    await guard.verify()
  } else if (probe.marker !== undefined) {
    assertAcceptedMarkerPresent(checkout.path, probe.marker, guard.gitdir)
  } else if (!(await isAcceptedMarkerStillPresent(checkout.path, guard.gitdir, options))) {
    throw differentCheckoutAtPathError(checkout.path)
  }
  return checkout
}

export async function probeWorktreeLock(
  repo: Repo,
  checkout: GitWorktreeInfo,
  marker?: string,
  options?: LocalWorktreeFilesystemOptions
): Promise<WorktreeLockProbe> {
  if (!marker || checkout.locked) {
    return { status: 'unknown' }
  }
  const sep = marker.lastIndexOf('#')
  const gitdir = sep > 0 ? marker.slice(0, sep) : ''
  if (!gitdir) {
    return { status: 'unknown' }
  }
  const override = options?.wslDistro?.trim() || undefined
  const distro = wslDistroForCommand(repo.path, override)
  // A WSL listing can report its drive-mounted checkout as a Windows path.
  const checkoutDistro = wslDistroForCommand(checkout.path, override ?? distro ?? undefined)
  if (distro && checkoutDistro?.toLowerCase() !== distro.toLowerCase()) {
    return { status: 'unknown' }
  }
  if (distro) {
    // Combine the marker read only when the guard itself reads this checkout in the same WSL distro.
    const includeMarker =
      wslDistroForCommand(checkout.path, override)?.toLowerCase() === distro.toLowerCase()
    const probeOptions = {
      includeMarker,
      recognizeAnnexLink: options?.recognizeAnnexLink === true
    }
    let result = await probeWslWorktreeAdminLock(
      distro,
      [repo.path, checkout.path],
      gitdir,
      probeOptions
    )
    if (result.status === 'resolve-common') {
      // A distro can expose Git only through the login environment used by the listing.
      const common = await readRepoCommonDirFromGit(repo.path, { wslDistro: distro }).catch(
        () => null
      )
      if (!common) {
        return { status: 'unknown' }
      }
      result = await probeWslWorktreeAdminLock(
        distro,
        [repo.path, checkout.path, common],
        gitdir,
        probeOptions
      )
    }
    return result.status === 'resolve-common' ? { status: 'unknown' } : result
  }
  try {
    const markerPath = resolve(checkout.path, gitdir)
    const admin = await realpath(markerPath)
    if (dirname(admin) !== join(repo.path, '.git', 'worktrees')) {
      const common =
        (await resolveGitCommonDirectory(repo.path)) ?? (await readRepoCommonDirFromGit(repo.path))
      if (!common || dirname(admin) !== (await realpath(join(common, 'worktrees')))) {
        return { status: 'unknown' }
      }
    }
    // Keep the checkout's drive mapping when resolving a relative backlink.
    if (!(await doesLinkedWorktreeAdminMatchPath(admin, checkout.path, {}, markerPath))) {
      return { status: 'unknown' }
    }
    return await lstat(join(admin, 'locked')).then(
      (): WorktreeLockProbe => ({ status: 'locked' }),
      (error: unknown): WorktreeLockProbe =>
        getErrorCode(error) === 'ENOENT' ? { status: 'unlocked' } : { status: 'unknown' }
    )
  } catch {
    return { status: 'unknown' }
  }
}
