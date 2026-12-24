import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { deriveGitRemoteIdentity } from '../../../../shared/git/remotes/git-remote-identity'
import {
  EXISTING_CHECKOUT_SUGGESTION_LIMIT,
  existingCheckoutFolderNames,
  rankExistingCheckouts,
  type ExistingCheckoutCandidate,
  type ExistingCheckoutSuggestion,
  type FindExistingCheckoutsArgs
} from '../../../../shared/project/host-setup/existing-checkout-suggestions'
import type { NestedRepoCandidate } from '../../../../shared/project/groups/project-group-types'
import {
  hasGitMarker,
  isRealLocalDirectory,
  readLocalDirectory,
  scanNestedReposWithFilesystem
} from '../../../project-groups/nested-repo-discovery'
import {
  findWslHostWindowsDrivePath,
  isSpelledOnWindowsDriveMount,
  readWslHostWindowsDriveMounts
} from '../../../runtime/terminal/launch/wsl-host-windows-drive-guard'
import type { WindowsDriveMount } from '../../../wsl/filesystem/wsl-guest-drive-mountinfo'
import { runGitProbeOnHost } from '../../../workspaces/catalog/repo-git-remote-identity'

const HOME_CHECKOUT_ROOTS = ['git', 'orca', 'src', 'code', 'projects', 'repos', 'dev', 'work']
// Reaches root/<group>/<owner>/<repo>/<checkout>; checkouts are never descended into, so depth stays cheap.
const ROOT_SCAN_DEPTH = 3
const ROOT_SCAN_TIMEOUT_MS = 5_000
const ROOT_SCAN_MAX_CANDIDATES = 300
const ROOT_SCAN_DEADLINE_MS = ROOT_SCAN_TIMEOUT_MS + 1_000
const MAX_REMOTE_PROBES = 60
const REMOTE_PROBE_CONCURRENCY = 6
const REMOTE_PROBE_TIMEOUT_MS = 3_000
const REMOTE_PROBES_DEADLINE_MS = 30_000
const PRIMARY_CHECK_DEADLINE_MS = 3_000

/** Orca's default clone parent sits beside its `workspaces` folder. */
function checkoutRootsFor(
  workspaceDir: string | undefined,
  extraRoots: readonly string[]
): string[] {
  const home = homedir()
  const roots = [...extraRoots]
  if (workspaceDir) {
    roots.push(workspaceDir)
    if (basename(workspaceDir) === 'workspaces') {
      roots.push(dirname(workspaceDir))
    }
  }
  roots.push(...HOME_CHECKOUT_ROOTS.map((name) => join(home, name)))
  return [...new Set(roots.filter((root) => isAbsolute(root)).map((root) => resolve(root)))]
}

async function scanRoot(
  { root, canonical }: CheckoutRoot,
  isCandidate: (path: string) => Promise<boolean>,
  mounts: readonly WindowsDriveMount[]
): Promise<NestedRepoCandidate[]> {
  const controller = new AbortController()
  let latest: NestedRepoCandidate[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  // The scanner checks its own timeout only between awaits; a hung mount must not hold the dialog.
  const deadline = new Promise<NestedRepoCandidate[]>((resolveDeadline) => {
    timer = setTimeout(() => {
      controller.abort()
      resolveDeadline(latest)
    }, ROOT_SCAN_DEADLINE_MS)
  })
  const scan = scanNestedReposWithFilesystem({
    path: root,
    signal: controller.signal,
    options: {
      maxDepth: ROOT_SCAN_DEPTH,
      maxRepos: ROOT_SCAN_MAX_CANDIDATES,
      timeoutMs: ROOT_SCAN_TIMEOUT_MS
    },
    onProgress: (progress) => {
      latest = progress.repos
    },
    filesystem: {
      // Hidden folders and drive mounts are never walked, so they spend none of the scan's budget.
      readDirectory: async (path) =>
        (await readLocalDirectory(path)).filter(
          (entry) =>
            !entry.isDirectory ||
            (!entry.name.startsWith('.') &&
              !isSpelledOnWindowsDriveMount(
                join(canonical, relative(root, path), entry.name),
                mounts
              ))
        ),
      isRealDirectory: isRealLocalDirectory,
      joinPath: join,
      basename,
      // The root is never a checkout itself: a dotfiles repo at home, or a root named like the
      // project, would otherwise stand for every checkout under it.
      hasGitMarker: (path) => path !== root && isCandidate(path),
      isSelectedPathGitRepo: () => false
    }
  }).then(
    (result) => result.repos,
    () => latest
  )
  try {
    return await Promise.race([scan, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/** Linked worktrees and submodules point `.git` at another repo; only primary checkouts qualify. */
async function isPrimaryCheckout(path: string): Promise<boolean> {
  try {
    return (await lstat(join(path, '.git'))).isDirectory()
  } catch {
    return false
  }
}

/** The primary checkouts among `repos`; a check unfinished at the deadline (a hung mount) counts as none. */
async function primaryCheckouts(
  repos: readonly NestedRepoCandidate[]
): Promise<NestedRepoCandidate[]> {
  const checked = await mapWithinDeadline(repos, PRIMARY_CHECK_DEADLINE_MS, false, (repo) =>
    isPrimaryCheckout(repo.path)
  )
  return repos.filter((_, index) => checked[index])
}

/** The remote that names the project, picked as setup picks it, so a recommendation is one setup accepts. */
async function readRemoteUrls(path: string, signal: AbortSignal): Promise<string[]> {
  try {
    const result = await runGitProbeOnHost(['remote', '-v'], path, LOCAL_EXECUTION_HOST_ID, {
      timeoutMs: REMOTE_PROBE_TIMEOUT_MS,
      hostGit: true,
      signal
    })
    const identity = result ? deriveGitRemoteIdentity(result.stdout) : null
    return identity ? [identity.remoteUrl] : []
  } catch {
    return []
  }
}

/** Runs `work` a few at a time; at the deadline it aborts, starts nothing more, and leaves unfinished items `fallback`. */
async function mapWithinDeadline<T, R>(
  items: readonly T[],
  deadlineMs: number,
  fallback: R,
  work: (item: T, signal: AbortSignal) => Promise<R>
): Promise<R[]> {
  const controller = new AbortController()
  const expired = new Promise<R>((resolveExpired) => {
    controller.signal.addEventListener('abort', () => resolveExpired(fallback), { once: true })
  })
  const timer = setTimeout(() => controller.abort(), deadlineMs)
  const results: R[] = items.map(() => fallback)
  let next = 0
  const workers = Array.from(
    { length: Math.min(REMOTE_PROBE_CONCURRENCY, items.length) },
    async () => {
      while (next < items.length && !controller.signal.aborted) {
        const index = next++
        results[index] = await Promise.race([work(items[index]!, controller.signal), expired])
      }
    }
  )
  try {
    await Promise.all(workers)
    return results
  } finally {
    clearTimeout(timer)
  }
}

/** A scan root and its resolved path, where mounts below it are spelled; links below it are never followed. */
type CheckoutRoot = { root: string; canonical: string }

/** The roots that resolve off a drive mount; a root unresolved at the deadline (a hung mount) is skipped. */
async function offerableRoots(
  roots: readonly string[],
  mounts: readonly WindowsDriveMount[]
): Promise<CheckoutRoot[]> {
  if (mounts.length === 0) {
    return roots.map((root) => ({ root, canonical: root }))
  }
  const resolved = await mapWithinDeadline(roots, PRIMARY_CHECK_DEADLINE_MS, null, (root) =>
    realpath(root).catch(() => null)
  )
  return roots.flatMap((root, index) => {
    const canonical = resolved[index]
    return canonical &&
      !isSpelledOnWindowsDriveMount(root, mounts) &&
      !isSpelledOnWindowsDriveMount(canonical, mounts)
      ? [{ root, canonical }]
      : []
  })
}

/** WSL-host orcad refuses projects on Windows drive mounts, so they are neither scanned nor offered. */
async function isOfferablePath(
  path: string,
  mounts: readonly WindowsDriveMount[]
): Promise<boolean> {
  if (mounts.length === 0) {
    return true
  }
  const found = await findWslHostWindowsDrivePath(path, {
    isWslHost: () => true,
    readMounts: async () => mounts,
    realpath: (target) => realpath(target)
  }).catch(() => null)
  return found === null
}

/** The offerable `paths`; a check unfinished at the deadline (a hung mount) counts as refused. */
async function offerablePaths<T>(
  items: readonly T[],
  pathOf: (item: T) => string,
  mounts: readonly WindowsDriveMount[]
): Promise<T[]> {
  if (mounts.length === 0) {
    return [...items]
  }
  const checked = await mapWithinDeadline(items, PRIMARY_CHECK_DEADLINE_MS, false, (item) =>
    isOfferablePath(pathOf(item), mounts)
  )
  return items.filter((_, index) => checked[index])
}

/** Finds checkouts of a project on this machine by scanning a few shallow, bounded roots. */
export async function findExistingCheckouts(
  args: FindExistingCheckoutsArgs & { workspaceDir?: string }
): Promise<ExistingCheckoutSuggestion[]> {
  // Folder projects match by their own name only, even when a former Git identity supplies a remote.
  const remoteUrl = args.kind === 'git' ? args.remoteUrl : undefined
  const names = existingCheckoutFolderNames(args.projectName, remoteUrl)
  const isNamed = (path: string): boolean => names.has(basename(path).toLowerCase())
  // Any git marker stops descent so checkouts and worktrees are never walked.
  const isCandidate =
    args.kind === 'git'
      ? hasGitMarker
      : async (path: string) => isNamed(path) || (await hasGitMarker(path))
  const mounts = await readWslHostWindowsDriveMounts().catch(() => [])
  const roots = await offerableRoots(
    checkoutRootsFor(args.workspaceDir, args.extraRoots ?? []),
    mounts
  )
  const found = (await Promise.all(roots.map((root) => scanRoot(root, isCandidate, mounts)))).flat()
  const deduped = [...new Map(found.map((repo) => [repo.path, repo])).values()]
  // Refused before any remote probe, so a checkout setup can't take never spends that budget.
  const unique = await offerablePaths(
    args.kind === 'git'
      ? await primaryCheckouts(deduped)
      : deduped.filter((repo) => isNamed(repo.path)),
    (repo) => repo.path,
    mounts
  )
  const probeRemotes = Boolean(remoteUrl)
  // Same-named checkouts are the likeliest remote matches, so they are probed first.
  const ordered = unique.sort(
    (left, right) =>
      Number(isNamed(right.path)) - Number(isNamed(left.path)) || left.depth - right.depth
  )
  const probed = probeRemotes ? ordered.slice(0, MAX_REMOTE_PROBES) : ordered
  // A probe unfinished at the deadline leaves no remotes, so the checkout can still match by name.
  const noRemotes: string[] = []
  const remoteUrls = probeRemotes
    ? await mapWithinDeadline(probed, REMOTE_PROBES_DEADLINE_MS, noRemotes, (repo, signal) =>
        readRemoteUrls(repo.path, signal)
      )
    : []
  const candidates: ExistingCheckoutCandidate[] = probed.map((repo, index) => ({
    path: repo.path,
    folderName: basename(repo.path),
    remoteUrls: remoteUrls[index] ?? []
  }))
  return rankExistingCheckouts({
    candidates,
    projectName: args.projectName,
    remoteUrl,
    limit: EXISTING_CHECKOUT_SUGGESTION_LIMIT
  })
}
