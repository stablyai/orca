import type { Dirent } from 'node:fs'
import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { isMissingTranscriptPathError } from './session-path-absence'

/**
 * Claude project folders moved to a NAS share or a synced folder and linked back into
 * `~/.claude/projects` are listed, resumed and deleted through the same rule: only a directory
 * link directly under a session root counts. Links deeper in the tree, and links to files, do not.
 */

/** A link target on an unreachable network mount must not stall a scan or a lookup. */
export const LINKED_SESSION_FOLDER_TIMEOUT_MS = 5_000

export type LinkedSessionFolder =
  | { kind: 'folder'; target: string }
  | { kind: 'skip' }
  | { kind: 'unreadable'; error: unknown }

/** Real path of the directory `linkPath` points at; dangling links and links to files are skipped. */
export async function resolveLinkedSessionFolder(
  linkPath: string,
  signal?: AbortSignal
): Promise<LinkedSessionFolder> {
  // WSL shares are read from Windows, which cannot follow a link inside the distro.
  if (isWslUncPath(linkPath)) {
    return { kind: 'skip' }
  }
  const resolution = (async (): Promise<LinkedSessionFolder> => {
    try {
      const target = await realpath(linkPath)
      return (await stat(target)).isDirectory() ? { kind: 'folder', target } : { kind: 'skip' }
    } catch (error) {
      return isMissingTranscriptPathError(error) ? { kind: 'skip' } : { kind: 'unreadable', error }
    }
  })()
  // Cancellation also lands on the fallback; callers check their signal before using it.
  return withTimeout(
    waitForPromiseWithSignal(resolution, signal),
    LINKED_SESSION_FOLDER_TIMEOUT_MS,
    {
      kind: 'unreadable',
      error: linkedFolderTimeoutError(linkPath)
    }
  )
}

function linkedFolderTimeoutError(linkPath: string): Error {
  return Object.assign(
    new Error(
      `Linked folder ${linkPath} did not respond within ${LINKED_SESSION_FOLDER_TIMEOUT_MS / 1000}s`
    ),
    { code: 'ETIMEDOUT' }
  )
}

/**
 * Decides which root children to follow during one scan. Shared by every root of an agent, so a
 * folder reached through two links, or through a link and a root that already holds it, is listed
 * once whatever order the roots are walked in.
 */
export class SessionRootChildLinks {
  private readonly followed = new Set<string>()
  private realRoots: Promise<string[]> | undefined

  constructor(private readonly rootDirs: readonly string[]) {}

  /** `folder` when the walk should enter `entry`; `unreadable` when the link target failed or stalled. */
  async resolve(
    entry: Dirent,
    linkPath: string,
    signal?: AbortSignal
  ): Promise<LinkedSessionFolder> {
    if (!entry.isSymbolicLink()) {
      return { kind: 'skip' }
    }
    const linked = await resolveLinkedSessionFolder(linkPath, signal)
    if (linked.kind !== 'folder') {
      return linked
    }
    // A target inside any root is already walked under its own name. Both sides are realpaths,
    // so the spelled comparison is enough and stays off the synchronous case-fold check.
    const roots = await waitForPromiseWithSignal(this.realRootDirs(), signal).catch(() => [])
    if (
      roots.some((root) => isDescendantOrEqualExact(linked.target, root)) ||
      this.followed.has(linked.target)
    ) {
      return { kind: 'skip' }
    }
    this.followed.add(linked.target)
    return linked
  }

  private realRootDirs(): Promise<string[]> {
    this.realRoots ??= Promise.all(
      this.rootDirs.map((root) =>
        isWslUncPath(root) ? Promise.resolve(null) : realpath(root).catch(() => null)
      )
    ).then((roots) => roots.filter((root): root is string => root !== null))
    return this.realRoots
  }
}

/** Only walks that opt in follow root-child links, so other agents keep today's listing. */
export async function followsRootChildLink(
  entry: Dirent,
  linkPath: string,
  options: { rootChildLinks?: SessionRootChildLinks; strictErrors?: boolean; signal?: AbortSignal }
): Promise<boolean> {
  if (!options.rootChildLinks) {
    return false
  }
  const linked = await options.rootChildLinks.resolve(entry, linkPath, options.signal)
  options.signal?.throwIfAborted()
  // Like an unreadable directory: strict lookups surface it, scans skip it.
  if (linked.kind === 'unreadable' && options.strictErrors) {
    throw linked.error
  }
  return linked.kind === 'folder'
}

/**
 * True when `candidate` sits below a directory link directly under `root` and really resolves
 * inside that link's target, the same folders a scan follows. Used where a realpath containment
 * check would otherwise reject a transcript the History list shows.
 */
export async function isInsideLinkedSessionFolder(
  root: string,
  candidate: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (!isAbsolute(root) || !isAbsolute(candidate) || isWslUncPath(candidate)) {
    return false
  }
  const segments = relative(resolve(root), resolve(candidate)).split(sep)
  if (
    segments.length < 2 ||
    segments[0] === '' ||
    segments.includes('..') ||
    isAbsolute(segments[0])
  ) {
    return false
  }
  const linkPath = join(resolve(root), segments[0])
  try {
    if (!(await lstat(linkPath)).isSymbolicLink()) {
      return false
    }
    const linked = await resolveLinkedSessionFolder(linkPath, signal)
    if (linked.kind !== 'folder') {
      return false
    }
    // A deeper link inside the target could still point anywhere, so the real path must agree.
    const real = await realpath(candidate)
    return real !== linked.target && isDescendantOrEqualExact(real, linked.target)
  } catch {
    return false
  }
}
