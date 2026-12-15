// Resolves an admitted Claude session JSONL strictly inside the conversation's own profile and project.

import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  encodeClaudeProjectPaths,
  isClaudeProjectOwnBucketName
} from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { isMissingTranscriptPathError } from '../../ai-vault/discovery/session-path-absence'
import type { AtRestHistoryResolveResult } from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'

const CLAUDE_HASHED_BUCKET_MIN_LENGTH = 200

async function lstatEntry(
  path: string,
  kind: 'file' | 'directory',
  signal: AbortSignal,
  assertCurrent?: () => void
): Promise<'match' | 'missing' | 'unavailable'> {
  signal.throwIfAborted()
  assertCurrent?.()
  try {
    const info = await waitForPromiseWithSignal(lstat(path), signal)
    signal.throwIfAborted()
    assertCurrent?.()
    return (kind === 'file' ? info.isFile() : info.isDirectory()) ? 'match' : 'unavailable'
  } catch (error) {
    signal.throwIfAborted()
    return isMissingTranscriptPathError(error) ? 'missing' : 'unavailable'
  }
}

export async function resolveAdmittedClaudeTranscriptPath(
  admittedHome: string,
  providerSessionId: string,
  cwd: string | undefined,
  signal: AbortSignal,
  assertCurrent?: () => void
): Promise<AtRestHistoryResolveResult> {
  const projectsDir = join(admittedHome, 'projects')
  const fileName = `${providerSessionId}.jsonl`
  const matches = new Set<string>()
  const trimmedCwd = cwd?.trim()
  const checkedBuckets = new Set<string>()

  const checkFile = async (candidate: string): Promise<boolean> => {
    const status = await lstatEntry(candidate, 'file', signal, assertCurrent)
    if (status === 'unavailable') {
      return false
    }
    if (status === 'match') {
      matches.add(candidate)
      return matches.size <= 1
    }
    return true
  }

  const scanBuckets = async (includeBucket: (name: string) => boolean): Promise<boolean> => {
    signal.throwIfAborted()
    assertCurrent?.()
    let buckets
    try {
      buckets = await waitForPromiseWithSignal(
        readdir(projectsDir, { withFileTypes: true }),
        signal
      )
    } catch (error) {
      signal.throwIfAborted()
      return isMissingTranscriptPathError(error)
    }
    for (const bucket of buckets) {
      signal.throwIfAborted()
      assertCurrent?.()
      if (bucket.isDirectory() && includeBucket(bucket.name)) {
        if (!(await checkFile(join(projectsDir, bucket.name, fileName)))) {
          return false
        }
      }
    }
    return true
  }

  if (trimmedCwd) {
    const encoded = encodeClaudeProjectPaths(trimmedCwd)
    for (const bucket of encoded) {
      checkedBuckets.add(bucket)
      const bucketDir = join(projectsDir, bucket)
      const dirStatus = await lstatEntry(bucketDir, 'directory', signal, assertCurrent)
      if (dirStatus === 'unavailable') {
        return { kind: 'unavailable' }
      }
      if (dirStatus === 'match' && !(await checkFile(join(bucketDir, fileName)))) {
        return { kind: 'unavailable' }
      }
    }
    if (
      encoded.some((value) => value.length > CLAUDE_HASHED_BUCKET_MIN_LENGTH) &&
      !(await scanBuckets(
        (name) =>
          !checkedBuckets.has(name) &&
          encoded.some((value) => isClaudeProjectOwnBucketName(name, value))
      ))
    ) {
      return { kind: 'unavailable' }
    }
  } else if (!(await scanBuckets(() => true))) {
    return { kind: 'unavailable' }
  }

  if (matches.size === 0) {
    return { kind: 'missing' }
  }
  return matches.size === 1
    ? { kind: 'found', transcriptPath: [...matches][0]! }
    : { kind: 'unavailable', error: new Error('ambiguous-claude-transcript') }
}
