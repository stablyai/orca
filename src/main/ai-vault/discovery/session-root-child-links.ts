import type { Dirent } from 'node:fs'
import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { sharedPromiseSettlementWaiters } from '../../../shared/concurrency/promise-settlement-waiters'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { needsWslHostResolution } from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import { isMissingTranscriptPathError } from './session-path-absence'

// Claude project folders can be directory links directly under a session root (a NAS share, a
// synced folder). Links deeper in the tree and links to files are not followed.

// Keeps an unreachable network mount from stalling a scan. The filesystem call itself cannot be
// cancelled and may keep running after callers stop waiting.
const LINKED_SESSION_FOLDER_TIMEOUT_MS = 5_000

export type LinkedSessionFolder =
  | { kind: 'folder'; target: string }
  | { kind: 'skip' }
  | { kind: 'unreadable'; error: unknown }

// Callers for the same link share one probe instead of starting another filesystem call.
const pendingProbes = new Map<string, { probe: Promise<LinkedSessionFolder>; startedAt: number }>()

/** Real path of the directory `linkPath` points at; dangling links and links to files are skipped. */
export async function resolveLinkedSessionFolder(
  linkPath: string,
  signal?: AbortSignal
): Promise<LinkedSessionFolder> {
  // WSL shares are read from Windows, which cannot follow a link inside the distro.
  if (isWslUncPath(linkPath)) {
    return { kind: 'skip' }
  }
  if (signal?.aborted) {
    return { kind: 'unreadable', error: signal.reason }
  }
  let pending = pendingProbes.get(linkPath)
  if (!pending) {
    const probe: Promise<LinkedSessionFolder> = probeLinkedFolder(linkPath).finally(() => {
      if (pendingProbes.get(linkPath)?.probe === probe) {
        pendingProbes.delete(linkPath)
      }
    })
    pending = { probe, startedAt: performance.now() }
    pendingProbes.set(linkPath, pending)
  }
  // A probe already past its deadline is stuck; later callers give up without waiting again.
  const timeoutMs = pending.startedAt + LINKED_SESSION_FOLDER_TIMEOUT_MS - performance.now()
  if (timeoutMs <= 0) {
    return { kind: 'unreadable', error: timeoutError(linkPath) }
  }
  try {
    return await waitBounded(pending.probe, timeoutMs, signal, () => timeoutError(linkPath))
  } catch (error) {
    return { kind: 'unreadable', error }
  }
}

async function probeLinkedFolder(linkPath: string): Promise<LinkedSessionFolder> {
  try {
    const target = await realpath(linkPath)
    return (await stat(target)).isDirectory() ? { kind: 'folder', target } : { kind: 'skip' }
  } catch (error) {
    return isMissingTranscriptPathError(error) ? { kind: 'skip' } : { kind: 'unreadable', error }
  }
}

function waitBounded<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  createTimeoutError?: () => Error
): Promise<T> {
  return sharedPromiseSettlementWaiters(promise).wait({ signal, timeoutMs, createTimeoutError })
}

function timeoutError(linkPath: string): Error {
  const seconds = LINKED_SESSION_FOLDER_TIMEOUT_MS / 1000
  return Object.assign(new Error(`Linked folder ${linkPath} did not respond within ${seconds}s`), {
    code: 'ETIMEDOUT'
  })
}

export type RootChildLink =
  | { kind: 'list'; path: string }
  | { kind: 'skip' }
  | { kind: 'unreadable'; error: unknown }

/**
 * Decides each root child link on its own, so the full scan and the workspace pass agree without
 * sharing state. A folder that is already walked is not listed again: a root itself, a root's own
 * child, or the folder an earlier root links under the same name (Claude names folders by cwd).
 */
export class SessionRootChildLinks {
  private realRoots?: Promise<readonly string[]>

  constructor(
    private readonly rootDirs: readonly string[],
    private readonly signal?: AbortSignal,
    /** Real paths of `rootDirs`, in the same order, when the caller already resolved them. */
    realRootDirs?: readonly string[]
  ) {
    if (realRootDirs) {
      this.realRoots = Promise.resolve(realRootDirs)
    }
  }

  /** Full scan: true when the walk should enter this link. Unreadable links are skipped. */
  async follows(entry: Dirent, linkPath: string): Promise<boolean> {
    const link = await this.resolve(entry, linkPath)
    return link.kind === 'list' && link.path === linkPath
  }

  /** Workspace pass: the path to list `linkPath`'s folder under, which may be a root's own child. */
  async resolve(entry: Dirent, linkPath: string): Promise<RootChildLink> {
    if (!entry.isSymbolicLink()) {
      return { kind: 'skip' }
    }
    const linked = await resolveLinkedSessionFolder(linkPath, this.signal)
    if (linked.kind !== 'folder') {
      return linked
    }
    const realRoots = await this.realRootDirs()
    this.signal?.throwIfAborted()
    if (realRoots.includes(linked.target)) {
      return { kind: 'skip' }
    }
    const holder = realRoots.indexOf(dirname(linked.target))
    if (holder !== -1) {
      return { kind: 'list', path: join(this.rootDirs[holder], basename(linked.target)) }
    }
    return (await this.linkedByEarlierRoot(linkPath, linked.target))
      ? { kind: 'skip' }
      : { kind: 'list', path: linkPath }
  }

  private async linkedByEarlierRoot(linkPath: string, target: string): Promise<boolean> {
    // Roots may be configured with a trailing separator, which `dirname` drops.
    const root = this.rootDirs.findIndex((dir) => resolve(dir) === dirname(resolve(linkPath)))
    for (const earlier of this.rootDirs.slice(0, Math.max(root, 0))) {
      const sameName = join(earlier, basename(linkPath))
      const linked = await resolveLinkedSessionFolder(sameName, this.signal)
      this.signal?.throwIfAborted()
      if (linked.kind === 'folder' && linked.target === target) {
        return true
      }
    }
    return false
  }

  private realRootDirs(): Promise<readonly string[]> {
    // A root that cannot be resolved keeps its own spelling, as when roots are deduplicated.
    this.realRoots ??= Promise.all(
      this.rootDirs.map((root) =>
        isWslUncPath(root) || this.signal?.aborted
          ? Promise.resolve(root)
          : waitBounded(realpath(root), LINKED_SESSION_FOLDER_TIMEOUT_MS, this.signal).catch(
              () => root
            )
      )
    )
    return this.realRoots
  }
}

/**
 * True when `candidate` is below a directory link directly under `root` and its real path is
 * inside that link's target. Admission and delete use it where a realpath check against the
 * root would reject a transcript the scan lists.
 */
export async function isInsideLinkedSessionFolder(
  root: string,
  candidate: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (
    !isAbsolute(root) ||
    !isAbsolute(candidate) ||
    isWslUncPath(root) ||
    isWslUncPath(candidate) ||
    needsWslHostResolution(candidate)
  ) {
    return false
  }
  const resolvedRoot = resolve(root)
  const resolvedCandidate = resolve(candidate)
  // On Windows another drive gives an absolute relative path.
  const rel = relative(resolvedRoot, resolvedCandidate)
  const segments = rel.split(sep)
  if (isAbsolute(rel) || segments.length < 2 || segments[0] === '' || segments[0] === '..') {
    return false
  }
  const linkPath = join(resolvedRoot, segments[0])
  try {
    if (!(await lstat(linkPath)).isSymbolicLink()) {
      return false
    }
    const linked = await resolveLinkedSessionFolder(linkPath, signal)
    if (linked.kind !== 'folder') {
      return false
    }
    // A deeper link inside the target could point anywhere, so the real path must agree.
    const real = await waitBounded(
      realpath(resolvedCandidate),
      LINKED_SESSION_FOLDER_TIMEOUT_MS,
      signal
    )
    return real !== linked.target && isDescendantOrEqualExact(real, linked.target)
  } catch {
    return false
  }
}
