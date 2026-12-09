import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { encodeClaudeProjectPaths } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { isMissingTranscriptPathError } from '../../ai-vault/discovery/session-path-absence'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { resolveLinkedSessionFolder } from '../../ai-vault/discovery/session-root-child-links'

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
async function isEntry(
  path: string,
  kind: 'file' | 'directory',
  options: ProbeOptions
): Promise<boolean> {
  options.signal?.throwIfAborted()
  options.assertCurrent?.()
  try {
    const info = await lstat(path)
    options.signal?.throwIfAborted()
    options.assertCurrent?.()
    return kind === 'file' ? info.isFile() : info.isDirectory()
  } catch (error) {
    options.signal?.throwIfAborted()
    if (options.strictErrors && !isAbsentForUserError(error)) {
      throw error
    }
    return false
  }
}

// A project folder moved elsewhere and linked back is listed by the History scan, so resume finds it too.
async function isLinkedBucket(path: string, options: ProbeOptions): Promise<boolean> {
  options.signal?.throwIfAborted()
  options.assertCurrent?.()
  try {
    if (!(await lstat(path)).isSymbolicLink()) {
      return false
    }
  } catch (error) {
    options.signal?.throwIfAborted()
    if (options.strictErrors && !isAbsentForUserError(error)) {
      throw error
    }
    return false
  }
  const linked = await resolveLinkedSessionFolder(path, options.signal)
  options.signal?.throwIfAborted()
  options.assertCurrent?.()
  if (linked.kind === 'unreadable' && options.strictErrors && !isAbsentForUserError(linked.error)) {
    throw linked.error
  }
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
    if (
      ((await isEntry(bucketDir, 'directory', hintOptions)) ||
        (await isLinkedBucket(bucketDir, hintOptions))) &&
      (await isEntry(join(bucketDir, fileName), 'file', hintOptions))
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
  // A dead linked folder must not hide a transcript in another bucket; report it only on a miss.
  let linkError: { error: unknown } | null = null
  for (const bucket of buckets) {
    options.assertCurrent?.()
    // Hinted buckets are probed again so their real I/O errors still surface under strictErrors.
    if (!bucket.isDirectory()) {
      if (!bucket.isSymbolicLink()) {
        continue
      }
      try {
        if (!(await isLinkedBucket(join(projectsDir, bucket.name), options))) {
          continue
        }
      } catch (error) {
        options.signal?.throwIfAborted()
        linkError ??= { error }
        continue
      }
    }
    const candidate = join(projectsDir, bucket.name, fileName)
    if (await isEntry(candidate, 'file', options)) {
      return candidate
    }
  }
  // A listing with no project folders probes nothing, so check cancellation before reporting a miss.
  options.signal?.throwIfAborted()
  if (linkError) {
    throw linkError.error
  }
  return null
}
