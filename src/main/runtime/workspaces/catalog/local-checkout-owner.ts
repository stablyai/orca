import { lstat, readlink, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  type ExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { isRuntimePathAbsolute } from '#shared/file-access/cross-platform-path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import {
  readGitAdminFile,
  resolveGitCommonDirectory
} from '#shared/git/metadata/git-common-directory'
import {
  resolveGitMetadataPath,
  resolveGitPathValue,
  type GitMetadataPathOptions
} from '#shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import { listLinkedWorktreePaths } from '#shared/git/worktrees/git-worktree-admin'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../../filesystem/local-file-io/local-regular-file-read'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { getWorktreeSharedLinkPathsAsync } from '../../../git/worktrees/content-paths/worktree-shared-directories'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { BACKGROUND_WORKTREE_FS_CONCURRENCY } from '../../../lib/worktree-background-fs-semaphore'
import {
  guardWslUncPathAccess,
  wslStopTripwireForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { assertPassiveReadEntersNoStoppedDistro } from '../../../wsl/filesystem/wsl-passive-link-read'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { runtimePathsEqual } from './runtime-worktree-path-identity'
import { parseExactWorktreeIdSelector } from './runtime-worktree-selection'
import { WORKSPACE_SELECTOR_NOT_FOUND } from './workspace-selector-candidates'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { hasErrorCode } from '#shared/errors/errno-code'

// A miss answers an interactive lookup, so a hung drive may delay it only briefly.
const CHECKOUT_OWNER_READ_BUDGET_MS = 500

export type ExplicitCheckout = { repoId: string | null; path: string }

/** The checkout a `path:` or `id:` selector names; null for any other selector. */
export function explicitCheckoutOf(selector: string): ExplicitCheckout | null {
  if (selector.startsWith('path:')) {
    const checkoutPath = selector.slice('path:'.length)
    return checkoutPath ? { repoId: null, path: checkoutPath } : null
  }
  const named = selector.startsWith('id:') ? parseExactWorktreeIdSelector(selector) : null
  return named && { repoId: named.repoId, path: named.path }
}

/** The registered local repo that may own the checkout; null when unreadable or out of time.
 * An `id:` names its repo, so its path is never read: a sandboxed plugin panel can supply it. */
export async function findLocalCheckoutOwner(
  checkout: ExplicitCheckout,
  repos: readonly Repo[]
): Promise<Repo | null> {
  const candidates = repos.filter(
    (repo) => !isFolderRepo(repo) && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
  )
  if (checkout.repoId !== null) {
    return candidates.find((repo) => repo.id === checkout.repoId) ?? null
  }
  if (candidates.length === 0) {
    return null
  }
  const expired = AbortSignal.timeout(CHECKOUT_OWNER_READ_BUDGET_MS)
  return withTimeout(
    readCheckoutOwner(checkout.path, candidates, expired),
    CHECKOUT_OWNER_READ_BUDGET_MS,
    null
  )
}

/** Whether the repo's own Git directory lists the checkout. Its path is compared, never read. */
export async function repoLinksCheckout(repo: Repo, checkoutPath: string): Promise<boolean> {
  const linked = await readLinkedWorktreePaths(repo.path)
  return linked?.some((worktreePath) => runtimePathsEqual(worktreePath, checkoutPath)) ?? false
}

async function readCheckoutOwner(
  checkoutPath: string,
  repos: readonly Repo[],
  expired: AbortSignal
): Promise<Repo | null> {
  const repoShares = new Set(repos.map((repo) => uncShareOf(repo.path)))
  const commonDirectory = await readCommonDirectory(checkoutPath, repoShares)
  if (!commonDirectory) {
    return null
  }
  // The usual owner is known by name alone, so no other repo's drive is touched.
  const named = repos.find((repo) =>
    areWorktreePathsEqual(path.join(repo.path, '.git'), commonDirectory)
  )
  if (named) {
    return named
  }
  return new Promise((resolve) => {
    let found = false
    // Answer on the first match: a repo on a hung drive holds only its own worker.
    void forEachWithConcurrency(repos, BACKGROUND_WORKTREE_FS_CONCURRENCY, async (repo) => {
      if (found || expired.aborted) {
        return
      }
      const candidate = await readCommonDirectory(repo.path, repoShares)
      if (candidate && areWorktreePathsEqual(candidate, commonDirectory)) {
        found = true
        resolve(repo)
      }
    }).then(() => resolve(null))
  })
}

/** One outstanding read per directory: a hung read cannot be cancelled, so repeated lookups must not
 * stack more. An older read may predate the checkout, so it is waited out, never joined. */
function oneReadPerDirectory<T, Args extends unknown[]>(
  read: (directory: string, ...args: Args) => Promise<T | null>
): (directory: string, ...args: Args) => Promise<T | null> {
  const pending = new Map<string, Promise<T | null>>()
  return async (directory, ...args) => {
    const older = pending.get(directory)
    if (older) {
      await older
      if (pending.get(directory) === older) {
        return null
      }
    }
    const shared = pending.get(directory)
    if (shared) {
      return shared
    }
    const settled = read(directory, ...args)
      // An unreadable directory has no known owner; the caller keeps its own selector error.
      .catch(() => null)
      .finally(() => pending.delete(directory))
    const bounded = withTimeout(settled, CHECKOUT_OWNER_READ_BUDGET_MS, null)
    pending.set(directory, bounded)
    return bounded
  }
}

async function readCheckoutPointer(file: string): Promise<string | null> {
  return guardWslUncPathAccess(file, async () => {
    const check = wslStopTripwireForPath(file)
    if (!(await lstat(file)).isFile()) {
      return null
    }
    check()
    const { handle, stats } = await openLocalRegularFile(file)
    try {
      return (await readLocalFileBounded(handle, 128 * 1024, stats.size)).toString('utf8')
    } finally {
      await handle.close()
    }
  })
}

// A linked checkout can name a project only if the project's own Git registration points back.
async function linkedCheckoutProject(
  checkout: string,
  options: GitMetadataPathOptions,
  purpose: 'read' | 'stage'
) {
  const check = wslStopTripwireForPath(checkout)
  const marker = await readCheckoutPointer(path.join(checkout, '.git'))
  const value = marker && parseGitdirMarkerPayload(marker)
  if (!value) {
    return null
  }
  // Git writes relative pointers from the physical checkout, not the alias used to open it.
  check()
  const root = path.isAbsolute(value)
    ? checkout
    : await guardWslUncPathAccess(checkout, () => realpath(checkout))
  if (uncShareOf(root) !== uncShareOf(checkout)) {
    return null
  }
  const dotGit = path.join(root, '.git')
  const admin = resolveGitMetadataPath(root, value, options)
  if (!admin || (uncShareOf(admin) !== null && uncShareOf(admin) !== uncShareOf(checkout))) {
    return null
  }
  const worktrees = path.dirname(admin)
  const common = path.dirname(worktrees)
  if (path.basename(worktrees) !== 'worktrees') {
    return null
  }
  const pointsTo = async (name: string, expected: string) => {
    check()
    const pointer = await readCheckoutPointer(path.join(admin, name))
    check()
    const resolved = pointer && resolveGitMetadataPath(admin, pointer, options)
    if (!resolved || areWorktreePathsEqual(resolved, expected)) {
      return Boolean(resolved)
    }
    // Git records the physical checkout. Never follow a mismatched pointer to verify it.
    return (
      name === 'gitdir' &&
      guardWslUncPathAccess(expected, async () =>
        areWorktreePathsEqual(resolved, await realpath(expected))
      )
    )
  }
  if (!(await pointsTo('commondir', common)) || !(await pointsTo('gitdir', dotGit))) {
    return null
  }
  if (path.basename(common) === '.git') {
    return path.dirname(common)
  }
  // --separate-git-dir has no backlink. Links can suggest a project, but only its .git can confirm it.
  check()
  const hints = await getWorktreeSharedLinkPathsAsync({ path: root }, purpose)
  let project: string | null = null
  await forEachWithConcurrency(hints, BACKGROUND_WORKTREE_FS_CONCURRENCY, async (rel) => {
    if (project) {
      return
    }
    check()
    const link = path.join(root, rel)
    try {
      const dest = resolveGitPathValue(path.dirname(link), await readlink(link), options)
      if (!dest || uncShareOf(dest) !== uncShareOf(root)) {
        return
      }
      let candidate = dest
      for (const _ of rel.split('/')) {
        candidate = path.dirname(candidate)
      }
      if (!areWorktreePathsEqual(path.join(candidate, rel), dest)) {
        return
      }
      check()
      const file = await readCheckoutPointer(path.join(candidate, '.git'))
      const marker = file && parseGitdirMarkerPayload(file)
      const directory = marker && resolveGitMetadataPath(candidate, marker, options)
      if (directory && areWorktreePathsEqual(directory, common)) {
        project = candidate
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error) && !hasErrorCode(error, 'EINVAL')) {
        throw error
      }
    }
  })
  if (!project && purpose === 'stage') {
    check()
    const args = ['--git-dir=.', 'config', '--no-includes', '--bool', '--get', 'core.bare']
    const { stdout } = await gitExecFileAsync(args, { cwd: common, wslDistro: options.wslDistro })
    if (stdout.trim() !== 'true') {
      throw new Error('Cannot verify shared directories. Stage paths individually.')
    }
  }
  return project
}

const readProjectForStatus = oneReadPerDirectory(linkedCheckoutProject)

export function readLinkedCheckoutProject(
  checkout: string,
  options: GitMetadataPathOptions,
  purpose: 'read' | 'stage'
) {
  if (purpose === 'read') {
    return readProjectForStatus(checkout, options, purpose)
  }
  // A cold start can exceed the Status budget. Never stage a shared link because a read timed out.
  return linkedCheckoutProject(checkout, options, purpose).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
}

const readLinkedWorktreePaths = oneReadPerDirectory((repoPath) =>
  guardWslUncPathAccess(repoPath, () =>
    listLinkedWorktreePaths(repoPath, { beforeTouch: wslStopTripwireForPath(repoPath) })
  )
)

const readCommonDirectory = oneReadPerDirectory(
  async (directory, repoShares: ReadonlySet<string | null>) => {
    // Checks every touched path, since a local .git file can point at another host or a stopped distro.
    const touch = async <T>(file: string, access: () => Promise<T>): Promise<T> => {
      const share = uncShareOf(file)
      if (share !== null && !repoShares.has(share)) {
        throw new Error('Refusing to contact a host no registered repo uses.')
      }
      return guardWslUncPathAccess(file, access)
    }
    const commonDirectory = await resolveGitCommonDirectory(
      directory,
      {},
      {
        statPath: (file) => touch(file, () => stat(file)),
        readPath: (file) => touch(file, () => readGitAdminFile(file)),
        join: path.join,
        resolvePath: (base, pointer) => resolveGitMetadataPath(base, pointer),
        parseMarker: parseGitdirMarkerPayload,
        isMissing: isDefinitiveAbsence
      }
    )
    return commonDirectory && touch(commonDirectory, () => realpath(commonDirectory))
  }
)

const readRealPath = oneReadPerDirectory((typedPath) =>
  guardWslUncPathAccess(typedPath, async () => {
    await assertPassiveReadEntersNoStoppedDistro(typedPath)
    return realpath(typedPath)
  })
)

type RegisteredPaths = Pick<RuntimeStore, 'getRepos' | 'getFolderWorkspaces'>

/** Matches a path selector as typed. Git registers physical paths, so a miss is matched once more at
 *  the typed path's real location, against this machine's rows only. */
export async function matchTypedOrRealPath<T>(
  store: RegisteredPaths | null,
  selector: string,
  requiredHostId: ExecutionHostId | undefined,
  match: (selector: string, requiredHostId?: ExecutionHostId) => Promise<T>
): Promise<T> {
  try {
    return await match(selector, requiredHostId)
  } catch (error) {
    const missed =
      error instanceof Error &&
      [WORKSPACE_SELECTOR_NOT_FOUND, 'repo_not_found'].includes(error.message)
    const local = (requiredHostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
    const real = missed && local && store ? await selectorAtRealPath(store, selector) : null
    if (real === null) {
      throw error
    }
    return match(real, LOCAL_EXECUTION_HOST_ID)
  }
}

async function selectorAtRealPath(store: RegisteredPaths, selector: string) {
  const prefix = selector.startsWith('path:') ? 'path:' : ''
  const typedPath = selector.slice(prefix.length)
  const share = uncShareOf(typedPath)
  const usesShare = (repo: Repo) =>
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID && uncShareOf(repo.path) === share
  // `worktree rm` deletes the folder a path finds, so a link neither finds one nor looks behind it.
  const isFolderWorkspacePath = (file: string) =>
    store.getFolderWorkspaces?.().some((row) => runtimePathsEqual(row.folderPath, file)) ?? false
  if (
    !isRuntimePathAbsolute(typedPath) ||
    isFolderWorkspacePath(typedPath) ||
    // Reading a share contacts its host, so only a share a local project uses may be read.
    (share !== null && !store.getRepos().some(usesShare))
  ) {
    return null
  }
  const real = await withTimeout(readRealPath(typedPath), CHECKOUT_OWNER_READ_BUDGET_MS, null)
  return real === null || runtimePathsEqual(real, typedPath) || isFolderWorkspacePath(real)
    ? null
    : `${prefix}${real}`
}

/** The host and share a UNC path contacts when read; null for a path on this machine. */
function uncShareOf(file: string): string | null {
  if (!/^[\\/]{2}/.test(file)) {
    return null
  }
  // `..` can climb out of a `\\?\UNC\` share, so compare the path Windows would open.
  const opened = path.win32.normalize(file)
  const wsl = parseWslUncPath(opened)
  if (wsl) {
    return `wsl$\\${wsl.distro}`.toLowerCase()
  }
  const [host, share] = opened.replace(/^\\\\(?:[?.]\\UNC\\)?/i, '').split('\\')
  return `${host}\\${share}`.toLowerCase()
}
