import { lstat, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import {
  claudeProjectBuckets,
  encodeClaudeProjectPaths
} from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import {
  isAbsentForUserError,
  isMissingTranscriptPathError
} from '../../ai-vault/discovery/session-path-absence'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import {
  isWslUncPath,
  parseWslUncPath,
  windowsDrivePathToLinux,
  wslUncPathToLinux
} from '../../../shared/file-access/wsl-paths'
import { wslGatedLstat } from '../transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../transcript-filesystem/wsl-transcript-fs-error'

// Ids become path segments here; a separator or dot segment would escape the bucket.
function isSafeClaudeSessionId(sessionId: string): boolean {
  return (
    sessionId !== '.' &&
    sessionId !== '..' &&
    !sessionId.includes('/') &&
    !sessionId.includes('\\') &&
    !sessionId.includes('\0')
  )
}

/** Join segments onto a Claude config/projects root while preserving WSL UNC prefixes on all platforms. */
export function joinClaudeProjectsPath(base: string, ...segments: string[]): string {
  if (!isWslUncPath(base)) {
    return join(base, ...segments)
  }
  const separator = base.includes('\\') ? '\\' : '/'
  return `${base.replace(/[\\/]+$/, '')}${separator}${segments.join(separator)}`
}

type ProbeOptions = { signal?: AbortSignal; strictErrors?: boolean; assertCurrent?: () => void }

// lstat, like the discovery walk's Dirent checks: symlinked files and deeper links can point outside this account.
async function entryKind(
  path: string,
  options: ProbeOptions & { hint?: boolean }
): Promise<'file' | 'directory' | 'link' | null> {
  options.signal?.throwIfAborted()
  options.assertCurrent?.()
  let info
  try {
    info = isWslUncPath(path)
      ? await wslGatedLstat(path, 'exact', options.signal)
      : await lstat(path)
  } catch (error) {
    options.signal?.throwIfAborted()
    const longHint = options.hint && errnoCodeOrUnknown(error) === 'ENAMETOOLONG'
    if (
      error instanceof WslTranscriptFsError ||
      (options.strictErrors && !longHint && !isAbsentForUserError(error))
    ) {
      throw error
    }
    return null
  }
  options.signal?.throwIfAborted()
  options.assertCurrent?.()
  if (info.isFile()) {
    return 'file'
  }
  if (info.isDirectory()) {
    return 'directory'
  }
  if (info.isSymbolicLink()) {
    return 'link'
  }
  return null
}

type LinkedLookup = { path: string | null; error?: unknown }

// The scan lists linked project folders, so resume looks in them too. Reads on a link's target share
// the link probes' cap and 5s deadline. A folder it can't read never stops the lookup; its error is
// kept, so a strict caller that finds the transcript nowhere else learns it may be there.
async function findInLinkedBucket(
  bucketDir: string,
  fileName: string,
  options: ProbeOptions
): Promise<LinkedLookup> {
  options.assertCurrent?.()
  const { callLinkedTarget, resolveLinkedSessionFolder } =
    await import('../../ai-vault/discovery/session-root-child-links')
  const linked = await resolveLinkedSessionFolder(bucketDir, options.signal)
  options.signal?.throwIfAborted()
  options.assertCurrent?.()
  if (linked.kind !== 'folder') {
    return linked.kind === 'unreadable' ? { path: null, error: linked.error } : { path: null }
  }
  const candidate = joinClaudeProjectsPath(bucketDir, fileName)
  let info
  try {
    info = await callLinkedTarget(candidate, () => lstat(candidate), options.signal)
  } catch (error) {
    options.signal?.throwIfAborted()
    return isMissingTranscriptPathError(error) ? { path: null } : { path: null, error }
  }
  options.signal?.throwIfAborted()
  options.assertCurrent?.()
  return { path: info.isFile() ? candidate : null }
}

/** A strict lookup missed, but a linked project folder that could hold the transcript was not read. */
export class LinkedSessionFolderUnavailableError extends Error {
  readonly code: string

  constructor(error: unknown) {
    super('A linked Claude project folder could not be read', { cause: error })
    this.name = 'LinkedSessionFolderUnavailableError'
    this.code = errnoCodeOrUnknown(error)
  }
}

// A miss after a linked folder could not be read is not proof of absence for a strict caller.
function linkedLookupResult(lookup: LinkedLookup, options: ProbeOptions): string | null {
  if (lookup.path === null && options.strictErrors && lookup.error !== undefined) {
    throw new LinkedSessionFolderUnavailableError(lookup.error)
  }
  return lookup.path
}

/**
 * For strict callers that search several stores in turn: a linked folder that could not be read is
 * reported only once every store has missed, so it never hides a transcript in a later store.
 */
export function deferLinkedFolderMisses(): { miss: (error: unknown) => null; end: () => null } {
  let unavailable: LinkedSessionFolderUnavailableError | undefined
  return {
    miss: (error) => {
      if (!(error instanceof LinkedSessionFolderUnavailableError)) {
        throw error
      }
      unavailable ??= error
      return null
    },
    end: () => {
      if (unavailable) {
        throw unavailable
      }
      return null
    }
  }
}

function addBuckets(target: Set<string>, buckets: Iterable<string>): void {
  for (const bucket of buckets) {
    target.add(bucket)
  }
}

async function claudeCwdBuckets(
  cwd: string,
  projectsDir: string,
  cwdBucketOnly: boolean
): Promise<Iterable<string>> {
  const wslProjects = parseWslUncPath(projectsDir)
  const linuxCwd = wslProjects
    ? (wslUncPathToLinux(cwd, wslProjects.distro) ?? windowsDrivePathToLinux(cwd))
    : null
  if (!cwdBucketOnly) {
    if (!linuxCwd) {
      return encodeClaudeProjectPaths(cwd)
    }
    // Check the guest Linux bucket before the UNC/Windows spelling for same-distro hits.
    return new Set([...encodeClaudeProjectPaths(linuxCwd), ...encodeClaudeProjectPaths(cwd)])
  }
  const buckets = new Set<string>()
  if (linuxCwd) {
    addBuckets(buckets, claudeProjectBuckets(linuxCwd))
  }
  addBuckets(buckets, claudeProjectBuckets(cwd))
  // Skip realpath on WSL UNC cwds (ungated 9P touch / no wsl.exe spawn on miss) and Win32 guest paths.
  if (!isWslUncPath(cwd) && !(wslProjects && process.platform === 'win32' && cwd.startsWith('/'))) {
    const resolved = await realpath(cwd).catch(() => null)
    if (resolved) {
      addBuckets(buckets, claudeProjectBuckets(resolved))
      const resolvedLinux = wslProjects ? windowsDrivePathToLinux(resolved) : null
      if (resolvedLinux) {
        addBuckets(buckets, claudeProjectBuckets(resolvedLinux))
      }
    }
  }
  return buckets
}

/** Probe only the cwd's own project buckets (using gated lstat on WSL UNC roots). */
export async function findClaudeCwdSessionFile(
  projectsDir: string,
  sessionId: string,
  options: ProbeOptions & { cwd?: string; cwdBucketOnly?: boolean }
): Promise<string | null> {
  return linkedLookupResult(await findInCwdBuckets(projectsDir, sessionId, options), options)
}

async function findInCwdBuckets(
  projectsDir: string,
  sessionId: string,
  options: ProbeOptions & { cwd?: string; cwdBucketOnly?: boolean }
): Promise<LinkedLookup> {
  if (!isSafeClaudeSessionId(sessionId) || !options.cwd?.trim()) {
    return { path: null }
  }
  const fileName = `${sessionId}.jsonl`
  const preferred = await claudeCwdBuckets(options.cwd, projectsDir, Boolean(options.cwdBucketOnly))
  const hintOptions = { ...options, hint: true }
  const linkOptions = { signal: options.signal, assertCurrent: options.assertCurrent }
  let error: unknown
  for (const bucket of preferred) {
    const bucketDir = joinClaudeProjectsPath(projectsDir, bucket)
    const kind = await entryKind(bucketDir, hintOptions)
    if (kind === 'link') {
      const linked = await findInLinkedBucket(bucketDir, fileName, linkOptions)
      if (linked.path) {
        return linked
      }
      error ??= linked.error
    } else if (
      kind === 'directory' &&
      (await entryKind(joinClaudeProjectsPath(bucketDir, fileName), hintOptions)) === 'file'
    ) {
      return { path: joinClaudeProjectsPath(bucketDir, fileName) }
    }
  }
  return { path: null, error }
}

/**
 * Claude writes `<projects>/<encoded cwd>/<id>.jsonl` and nothing deeper is a session transcript,
 * so probe the cwd's buckets, then (unless cwdBucketOnly) each bucket once, and stop at the first file.
 */
export async function findClaudeSessionFile(
  projectsDir: string,
  sessionId: string,
  options: ProbeOptions & { cwd?: string; cwdBucketOnly?: boolean }
): Promise<string | null> {
  if (!isSafeClaudeSessionId(sessionId)) {
    return null
  }
  const cwdLookup = await findInCwdBuckets(projectsDir, sessionId, options)
  if (cwdLookup.path || options.cwdBucketOnly) {
    return linkedLookupResult(cwdLookup, options)
  }
  const fileName = `${sessionId}.jsonl`

  options.signal?.throwIfAborted()
  options.assertCurrent?.()
  let buckets
  try {
    buckets = await readdir(projectsDir, { withFileTypes: true })
  } catch (error) {
    options.signal?.throwIfAborted()
    if (options.strictErrors && !isMissingTranscriptPathError(error)) {
      throw error
    }
    return null
  }
  // Plain folders first, so a stalled link never delays them.
  const linkedBuckets: string[] = []
  for (const bucket of buckets) {
    options.assertCurrent?.()
    if (bucket.isSymbolicLink()) {
      linkedBuckets.push(join(projectsDir, bucket.name))
      continue
    }
    if (!bucket.isDirectory()) {
      continue
    }
    const candidate = join(projectsDir, bucket.name, fileName)
    if ((await entryKind(candidate, options)) === 'file') {
      return candidate
    }
  }
  // All links at once, so stalled ones share one bounded wait.
  const linkOptions = { signal: options.signal, assertCurrent: options.assertCurrent }
  const linked = await Promise.all(
    linkedBuckets.map((bucketDir) => findInLinkedBucket(bucketDir, fileName, linkOptions))
  )
  const hit = linked.find((lookup) => lookup.path !== null)
  if (hit) {
    return hit.path
  }
  // A listing with no project folders probes nothing, so check cancellation before reporting a miss.
  options.signal?.throwIfAborted()
  const error = cwdLookup.error ?? linked.find((lookup) => lookup.error !== undefined)?.error
  return linkedLookupResult({ path: null, error }, options)
}
