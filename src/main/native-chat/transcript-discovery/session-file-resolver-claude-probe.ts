import { lstat, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import {
  claudeProjectBuckets,
  encodeClaudeProjectPaths
} from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { isMissingTranscriptPathError } from '../../ai-vault/discovery/session-path-absence'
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
      (options.strictErrors && !longHint && !isMissingTranscriptPathError(error))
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

// The scan lists linked project folders, so resume looks in them too. Like the scan, it skips a
// linked folder it can't read, so a dead link never stops the lookup in other folders or accounts.
async function isLinkedBucket(path: string, options: ProbeOptions): Promise<boolean> {
  options.assertCurrent?.()
  const { resolveLinkedSessionFolder } =
    await import('../../ai-vault/discovery/session-root-child-links')
  const linked = await resolveLinkedSessionFolder(path, options.signal)
  options.signal?.throwIfAborted()
  options.assertCurrent?.()
  return linked.kind === 'folder'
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
  if (!isSafeClaudeSessionId(sessionId) || !options.cwd?.trim()) {
    return null
  }
  const fileName = `${sessionId}.jsonl`
  const preferred = await claudeCwdBuckets(options.cwd, projectsDir, Boolean(options.cwdBucketOnly))
  const hintOptions = { ...options, hint: true }
  const linkOptions = { signal: options.signal, assertCurrent: options.assertCurrent }
  for (const bucket of preferred) {
    const bucketDir = joinClaudeProjectsPath(projectsDir, bucket)
    const kind = await entryKind(bucketDir, hintOptions)
    const linked = kind === 'link' && (await isLinkedBucket(bucketDir, linkOptions))
    // Like the fallback pass, a linked folder is read without strictErrors.
    const fileOptions = linked ? linkOptions : hintOptions
    if (
      (kind === 'directory' || linked) &&
      (await entryKind(joinClaudeProjectsPath(bucketDir, fileName), fileOptions)) === 'file'
    ) {
      return joinClaudeProjectsPath(bucketDir, fileName)
    }
  }
  return null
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
  const cwdHit = await findClaudeCwdSessionFile(projectsDir, sessionId, options)
  if (cwdHit || options.cwdBucketOnly) {
    return cwdHit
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
  // All links at once, so stalled ones share one bounded wait. Read without strictErrors, so one
  // unreadable link never fails the lookup.
  const linkOptions = { signal: options.signal, assertCurrent: options.assertCurrent }
  const linkedCandidates = await Promise.all(
    linkedBuckets.map(async (bucketDir) => {
      const candidate = join(bucketDir, fileName)
      return (await isLinkedBucket(bucketDir, linkOptions)) &&
        (await entryKind(candidate, linkOptions)) === 'file'
        ? candidate
        : null
    })
  )
  const linkedCandidate = linkedCandidates.find((candidate) => candidate !== null)
  if (linkedCandidate) {
    return linkedCandidate
  }
  // A listing with no project folders probes nothing, so check cancellation before reporting a miss.
  options.signal?.throwIfAborted()
  return null
}
