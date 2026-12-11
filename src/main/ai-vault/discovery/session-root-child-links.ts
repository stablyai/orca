import { lstat, readdir, readlink, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { sharedPromiseSettlementWaiters } from '../../../shared/concurrency/promise-settlement-waiters'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { needsWslHostResolution } from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import { isMissingTranscriptPathError } from './session-path-absence'

// Claude project folders can be directory links directly under a session root (a NAS share, a
// synced folder). Links deeper in the tree are not followed, and a link to a file lists nothing.
// Callers import this module on use so workers that share the scanner's startup chunk stay within
// their size budgets.

// Keeps an unreachable network mount from stalling a scan. The filesystem call itself cannot be
// cancelled and may keep running after callers stop waiting.
const LINKED_SESSION_FOLDER_TIMEOUT_MS = 5_000

export type LinkedSessionFolder =
  | { kind: 'folder'; target: string }
  | { kind: 'skip' }
  | { kind: 'unreadable'; error: unknown }

// Callers for the same link share one probe instead of starting another filesystem call. Keyed by
// the link's own text, so a link replaced while its old target hangs gets a fresh probe.
const pendingProbes = new Map<string, { probe: Promise<LinkedSessionFolder>; startedAt: number }>()

/** Real path `linkPath` points at; dangling links are skipped. */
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
  let key: string
  try {
    key = `${linkPath}\0${await readlink(linkPath)}`
  } catch (error) {
    return isMissingTranscriptPathError(error) ? { kind: 'skip' } : { kind: 'unreadable', error }
  }
  let pending = pendingProbes.get(key)
  if (!pending) {
    // A probe past its deadline still holds a threadpool thread. Starting more while it hangs would
    // let links on the same dead mount take the threads every other filesystem call needs.
    if (hasStalledProbe()) {
      return { kind: 'unreadable', error: stalledError(linkPath) }
    }
    const probe: Promise<LinkedSessionFolder> = probeLinkedFolder(linkPath).finally(() => {
      if (pendingProbes.get(key)?.probe === probe) {
        pendingProbes.delete(key)
      }
    })
    pending = { probe, startedAt: performance.now() }
    pendingProbes.set(key, pending)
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

function hasStalledProbe(): boolean {
  const deadline = performance.now() - LINKED_SESSION_FOLDER_TIMEOUT_MS
  for (const { startedAt } of pendingProbes.values()) {
    if (startedAt <= deadline) {
      return true
    }
  }
  return false
}

async function probeLinkedFolder(linkPath: string): Promise<LinkedSessionFolder> {
  try {
    // One call on the target: a link to a file fails its listing with ENOTDIR, which reads as absent.
    return { kind: 'folder', target: await realpath(linkPath) }
  } catch (error) {
    return isMissingTranscriptPathError(error) ? { kind: 'skip' } : { kind: 'unreadable', error }
  }
}

function waitBounded<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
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

function stalledError(linkPath: string): Error {
  return Object.assign(
    new Error(
      `Linked folder ${linkPath} was not read while another linked folder is not responding`
    ),
    { code: 'ETIMEDOUT' }
  )
}

function cached<T>(cache: Map<string, T>, key: string, create: () => T): T {
  let value = cache.get(key)
  if (value === undefined) {
    value = create()
    cache.set(key, value)
  }
  return value
}

export type RootChildLink =
  | { kind: 'list'; path: string }
  | { kind: 'skip' }
  | { kind: 'unreadable'; error: unknown }

type RootLinkListing =
  | { kind: 'links'; paths: readonly string[] }
  | { kind: 'unreadable'; error: unknown }

/**
 * Decides each root child link from the folders on disk, not from what a walk has seen, so the full
 * scan and the workspace pass agree without sharing state. A folder is listed under one path only:
 * a root itself is skipped, a root's own child keeps that path, and a folder several links point at
 * is listed under the first of them, by root order and then by name.
 */
export class SessionRootChildLinks {
  private realRoots?: Promise<readonly string[]>
  // One scan reads each link and each root once, however many links ask about them.
  private readonly folders = new Map<string, Promise<LinkedSessionFolder>>()
  private readonly listings = new Map<string, Promise<RootLinkListing>>()

  constructor(
    private readonly rootDirs: readonly string[],
    private readonly signal?: AbortSignal
  ) {}

  /** Full scan: true when the walk should enter this link. Unreadable links are skipped. */
  async follows(linkPath: string): Promise<boolean> {
    const link = await this.resolve(linkPath)
    return link.kind === 'list' && link.path === linkPath
  }

  /** Workspace pass: the path to list `linkPath`'s folder under, which may be a root's own child. */
  async resolve(linkPath: string): Promise<RootChildLink> {
    const own = this.rootIndex(linkPath)
    // Start on every link this one may be compared with, so several offline links cost one wait.
    for (const root of this.rootDirs.slice(0, own + 1)) {
      void this.listing(root)
    }
    const linked = await this.folder(linkPath)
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
    const first = await this.firstEarlierLink(own, linkPath, linked.target)
    this.signal?.throwIfAborted()
    return first
  }

  /**
   * The first link to the same folder, by root order and then by name, which may be `linkPath`.
   * Only earlier links are read, all at once, so a stalled link in a later root never holds this one.
   */
  private async firstEarlierLink(
    own: number,
    linkPath: string,
    target: string
  ): Promise<RootChildLink> {
    const listings = await Promise.all(
      this.rootDirs.slice(0, own + 1).map((root) => this.listing(root))
    )
    const name = basename(linkPath)
    const earlier: string[] = []
    for (const [index, listing] of listings.entries()) {
      if (listing.kind === 'unreadable') {
        return listing
      }
      earlier.push(
        ...(index === own ? listing.paths.filter((path) => basename(path) < name) : listing.paths)
      )
    }
    const folders = await Promise.all(earlier.map((path) => this.folder(path)))
    const first = earlier.find((_path, index) => {
      const folder = folders[index]
      return folder.kind === 'folder' && folder.target === target
    })
    return { kind: 'list', path: first ?? linkPath }
  }

  private rootIndex(linkPath: string): number {
    // Roots may be configured with a trailing separator, which `dirname` drops.
    return this.rootDirs.findIndex((dir) => resolve(dir) === dirname(resolve(linkPath)))
  }

  private listing(root: string): Promise<RootLinkListing> {
    return cached(this.listings, root, async () => {
      const listing = await this.listRootLinks(root)
      for (const path of listing.kind === 'links' ? listing.paths : []) {
        void this.folder(path)
      }
      return listing
    })
  }

  private folder(linkPath: string): Promise<LinkedSessionFolder> {
    return cached(this.folders, linkPath, () => resolveLinkedSessionFolder(linkPath, this.signal))
  }

  private async listRootLinks(root: string): Promise<RootLinkListing> {
    if (isWslUncPath(root)) {
      return { kind: 'links', paths: [] }
    }
    try {
      const entries = await waitBounded(
        readdir(root, { withFileTypes: true }),
        LINKED_SESSION_FOLDER_TIMEOUT_MS,
        this.signal
      )
      // Code-unit order, so every platform picks the same first name.
      const names = entries.filter((entry) => entry.isSymbolicLink()).map((entry) => entry.name)
      names.sort()
      return { kind: 'links', paths: names.map((name) => join(root, name)) }
    } catch (error) {
      // Without the listing the earlier links are unknown, so the link is reported, not listed twice.
      return isMissingTranscriptPathError(error)
        ? { kind: 'links', paths: [] }
        : { kind: 'unreadable', error }
    }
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
 * True when `candidate` is below a directory link directly under one of `roots` and its real path
 * is inside that link's target. Admission and delete use it where a realpath check against the
 * root would reject a transcript the scan lists.
 */
export async function isInsideLinkedSessionFolder(
  roots: readonly string[],
  candidate: string
): Promise<boolean> {
  for (const root of roots) {
    if (await isInsideRootLinkedFolder(root, candidate)) {
      return true
    }
  }
  return false
}

async function isInsideRootLinkedFolder(root: string, candidate: string): Promise<boolean> {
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
    const linked = await resolveLinkedSessionFolder(linkPath)
    if (linked.kind !== 'folder') {
      return false
    }
    // A deeper link inside the target could point anywhere, so the real path must agree.
    const real = await waitBounded(realpath(resolvedCandidate), LINKED_SESSION_FOLDER_TIMEOUT_MS)
    // Case-sensitive, since both come from realpath: Windows path comparison ignores case, which
    // would admit a case-variant sibling of the target in a case-sensitive folder.
    return real.startsWith(linked.target.endsWith(sep) ? linked.target : linked.target + sep)
  } catch {
    return false
  }
}
