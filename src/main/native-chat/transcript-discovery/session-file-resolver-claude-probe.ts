import { lstat, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import {
  claudeProjectBuckets,
  encodeClaudeProjectPaths
} from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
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

type ProbeOptions = { signal?: AbortSignal; strictErrors?: boolean; assertCurrent?: () => void }

// lstat, like the discovery walk's Dirent checks: symlinked buckets and files can point outside this account.
async function isEntry(
  path: string,
  kind: 'file' | 'directory',
  options: ProbeOptions & { hint?: boolean }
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
    const longHint = options.hint && errnoCodeOrUnknown(error) === 'ENAMETOOLONG'
    if (options.strictErrors && !longHint && !isMissingTranscriptPathError(error)) {
      throw error
    }
    return false
  }
}

async function claudeLaunchCwdBuckets(cwd: string): Promise<Set<string>> {
  const buckets = claudeProjectBuckets(cwd)
  const resolved = await realpath(cwd).catch(() => null)
  for (const bucket of resolved ? claudeProjectBuckets(resolved) : []) {
    buckets.add(bucket)
  }
  return buckets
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
  const fileName = `${sessionId}.jsonl`
  // A launch probe checks only the cwd's own buckets (given and resolved), as Claude's --session-id check does; other lookups fall back to every bucket.
  let preferred: Iterable<string> = []
  if (options.cwd?.trim()) {
    preferred = options.cwdBucketOnly
      ? await claudeLaunchCwdBuckets(options.cwd)
      : encodeClaudeProjectPaths(options.cwd)
  }
  const hintOptions = { ...options, hint: true }
  for (const bucket of preferred) {
    const bucketDir = join(projectsDir, bucket)
    if (
      (await isEntry(bucketDir, 'directory', hintOptions)) &&
      (await isEntry(join(bucketDir, fileName), 'file', hintOptions))
    ) {
      return join(bucketDir, fileName)
    }
  }
  if (options.cwdBucketOnly) {
    return null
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
  for (const bucket of buckets) {
    options.assertCurrent?.()
    if (!bucket.isDirectory()) {
      continue
    }
    const candidate = join(projectsDir, bucket.name, fileName)
    if (await isEntry(candidate, 'file', options)) {
      return candidate
    }
  }
  // A listing with no project folders probes nothing, so check cancellation before reporting a miss.
  options.signal?.throwIfAborted()
  return null
}
