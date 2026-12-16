import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { encodeClaudeProjectPaths } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { isMissingTranscriptPathError } from '../../ai-vault/discovery/session-path-absence'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'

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

// A bucket this user can't read can't hold a transcript their Claude can resume (e.g. one left by `sudo claude`).
function isAbsentForUserError(error: unknown): boolean {
  return isMissingTranscriptPathError(error) || errnoCodeOrUnknown(error) === 'EACCES'
}

type ProbeOptions = { signal?: AbortSignal; strictErrors?: boolean; assertCurrent?: () => void }

// lstat, like the discovery walk's Dirent checks: symlinked files and deeper links can point outside this account.
async function entryKind(
  path: string,
  options: ProbeOptions
): Promise<'file' | 'directory' | 'link' | null> {
  options.signal?.throwIfAborted()
  options.assertCurrent?.()
  try {
    const info = await lstat(path)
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
  } catch (error) {
    options.signal?.throwIfAborted()
    if (options.strictErrors && !isAbsentForUserError(error)) {
      throw error
    }
    return null
  }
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

/**
 * Claude writes `<projects>/<encoded cwd>/<id>.jsonl` and nothing deeper is a session transcript,
 * so probe the cwd bucket, then each bucket once, and stop at the first file.
 */
export async function findClaudeSessionFile(
  projectsDir: string,
  sessionId: string,
  options: ProbeOptions & { cwd?: string }
): Promise<string | null> {
  if (!isSafeClaudeSessionId(sessionId)) {
    return null
  }
  const fileName = `${sessionId}.jsonl`
  // Encode the cwd as given, like Claude does; a hint that can't name a bucket (too long) only falls back.
  const preferred = options.cwd?.trim() ? encodeClaudeProjectPaths(options.cwd) : []
  const hintOptions = { signal: options.signal, assertCurrent: options.assertCurrent }
  for (const bucket of preferred) {
    const bucketDir = join(projectsDir, bucket)
    const kind = await entryKind(bucketDir, hintOptions)
    if (
      (kind === 'directory' ||
        (kind === 'link' && (await isLinkedBucket(bucketDir, hintOptions)))) &&
      (await entryKind(join(bucketDir, fileName), hintOptions)) === 'file'
    ) {
      return join(bucketDir, fileName)
    }
  }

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
    // Hinted buckets are probed again so their real I/O errors still surface under strictErrors.
    const candidate = join(projectsDir, bucket.name, fileName)
    if ((await entryKind(candidate, options)) === 'file') {
      return candidate
    }
  }
  // All links at once, so stalled ones share one bounded wait. Read without strictErrors, like the
  // hinted buckets above.
  const linkedCandidates = await Promise.all(
    linkedBuckets.map(async (bucketDir) => {
      const candidate = join(bucketDir, fileName)
      return (await isLinkedBucket(bucketDir, hintOptions)) &&
        (await entryKind(candidate, hintOptions)) === 'file'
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
