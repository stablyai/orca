import type { Dirent } from 'node:fs'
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

// A call on a dead mount holds one of libuv's threadpool threads (4 by default) until the mount
// answers, and every async fs, zlib, crypto and DNS call in the process shares that pool. So at most
// this many calls on link targets run at once per process. The rest queue, and each caller is still
// bounded by its own deadline. Two, not one, so one dead mount leaves a slot for healthy links.
const MAX_TARGET_CALLS = 2
let targetCalls = 0
const queuedTargetCalls: { run: () => void; drop: () => void; queuedAt: number }[] = []

function callTarget<T>(call: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = (): void => {
      targetCalls++
      void call()
        .then(resolve, reject)
        .finally(() => {
          targetCalls--
          startNextTargetCall()
        })
    }
    if (targetCalls < MAX_TARGET_CALLS) {
      run()
    } else {
      const drop = (): void =>
        reject(
          Object.assign(new Error('Linked folder call expired in the queue'), { code: 'ETIMEDOUT' })
        )
      queuedTargetCalls.push({ run, drop, queuedAt: performance.now() })
    }
  })
}

// A queued call whose callers stopped waiting is dropped, not started late on a mount that may still
// be dead.
function startNextTargetCall(): void {
  const expired = performance.now() - LINKED_SESSION_FOLDER_TIMEOUT_MS
  for (let next = queuedTargetCalls.shift(); next; next = queuedTargetCalls.shift()) {
    if (next.queuedAt > expired) {
      next.run()
      return
    }
    next.drop()
  }
}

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
      return {
        kind: 'unreadable',
        error: unansweredError(
          linkPath,
          'was not read while another linked folder is not responding'
        )
      }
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
    return { kind: 'unreadable', error: timedOut(linkPath) }
  }
  try {
    return await waitBounded(pending.probe, timeoutMs, signal, () => timedOut(linkPath))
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
    return { kind: 'folder', target: await callTarget(() => realpath(linkPath)) }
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

function timedOut(linkPath: string): Error {
  return unansweredError(
    linkPath,
    `did not respond within ${LINKED_SESSION_FOLDER_TIMEOUT_MS / 1000}s`
  )
}

function unansweredError(linkPath: string, reason: string): Error {
  return Object.assign(new Error(`Linked folder ${linkPath} ${reason}`), { code: 'ETIMEDOUT' })
}

function cached<K, T>(cache: Map<K, T>, key: K, create: () => T): T {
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

type FirstLinks =
  | { kind: 'links'; byTarget: Map<string, string> }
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
  private readonly firstLinks = new Map<number, Promise<FirstLinks>>()

  constructor(
    private readonly rootDirs: readonly string[],
    private readonly signal?: AbortSignal
  ) {}

  /** Full scan: true when the walk should enter this root child link. Unreadable links are skipped. */
  async follows(entry: Dirent, linkPath: string, depth: number): Promise<boolean> {
    if (depth !== 0 || !entry.isSymbolicLink()) {
      return false
    }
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
    const first = await this.firstLinksUpTo(own)
    this.signal?.throwIfAborted()
    return first.kind === 'links'
      ? { kind: 'list', path: first.byTarget.get(linked.target) ?? linkPath }
      : first
  }

  /**
   * The first link to each folder in the roots up to `own`, by root order and then by name, worked
   * out once per scan. Later roots are not read, so a stalled link there never holds this one.
   */
  private firstLinksUpTo(own: number): Promise<FirstLinks> {
    return cached(this.firstLinks, own, async (): Promise<FirstLinks> => {
      const listings = await Promise.all(
        this.rootDirs.slice(0, own + 1).map((root) => this.listing(root))
      )
      const paths: string[] = []
      for (const listing of listings) {
        if (listing.kind === 'unreadable') {
          return listing
        }
        paths.push(...listing.paths)
      }
      const folders = await Promise.all(paths.map((path) => this.folder(path)))
      const byTarget = new Map<string, string>()
      for (const [index, folder] of folders.entries()) {
        if (folder.kind === 'folder' && !byTarget.has(folder.target)) {
          byTarget.set(folder.target, paths[index])
        }
      }
      return { kind: 'links', byTarget }
    })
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
    const real = await waitBounded(
      callTarget(() => realpath(resolvedCandidate)),
      LINKED_SESSION_FOLDER_TIMEOUT_MS
    )
    // Case-sensitive, since both come from realpath: Windows path comparison ignores case, which
    // would admit a case-variant sibling of the target in a case-sensitive folder.
    return real.startsWith(linked.target.endsWith(sep) ? linked.target : linked.target + sep)
  } catch {
    return false
  }
}
