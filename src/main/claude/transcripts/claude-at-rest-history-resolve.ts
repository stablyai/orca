// Resolves an admitted Claude session JSONL strictly inside the conversation's own profile and project.

import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  encodeClaudeProjectPaths,
  isClaudeProjectOwnBucketName
} from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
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
  let info
  try {
    info = await waitForPromiseWithSignal(lstat(path), signal)
  } catch (error) {
    signal.throwIfAborted()
    return isMissingTranscriptPathError(error) || errnoCodeOrUnknown(error) === 'ENAMETOOLONG'
      ? 'missing'
      : 'unavailable'
  }
  signal.throwIfAborted()
  assertCurrent?.()
  return (kind === 'file' ? info.isFile() : info.isDirectory()) ? 'match' : 'unavailable'
}

export async function resolveAdmittedClaudeTranscriptPath(
  admittedHome: string,
  providerSessionId: string,
  cwd: string | undefined,
  signal: AbortSignal,
  assertCurrent?: () => void
): Promise<AtRestHistoryResolveResult> {
  if (!cwd?.trim()) {
    return { kind: 'unavailable' }
  }
  const projectsDir = join(admittedHome, 'projects')
  const fileName = `${providerSessionId}.jsonl`
  const matches = new Set<string>()
  const checkedBuckets = new Set<string>()
  const encoded = encodeClaudeProjectPaths(cwd)

  const checkFile = async (candidate: string): Promise<boolean> => {
    const status = await lstatEntry(candidate, 'file', signal, assertCurrent)
    if (status === 'unavailable') {
      return false
    }
    if (status === 'match') {
      matches.add(candidate)
    }
    return matches.size <= 1
  }

  for (const bucket of encoded) {
    checkedBuckets.add(bucket)
    const bucketDir = join(projectsDir, bucket)
    const dirStatus = await lstatEntry(bucketDir, 'directory', signal, assertCurrent)
    if (
      dirStatus === 'unavailable' ||
      (dirStatus === 'match' && !(await checkFile(join(bucketDir, fileName))))
    ) {
      return { kind: 'unavailable' }
    }
  }

  if (encoded.some((value) => value.length > CLAUDE_HASHED_BUCKET_MIN_LENGTH)) {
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
      if (!isMissingTranscriptPathError(error)) {
        return { kind: 'unavailable' }
      }
      buckets = []
    }
    for (const bucket of buckets) {
      signal.throwIfAborted()
      assertCurrent?.()
      if (
        bucket.isDirectory() &&
        !checkedBuckets.has(bucket.name) &&
        encoded.some((value) => isClaudeProjectOwnBucketName(bucket.name, value)) &&
        !(await checkFile(join(projectsDir, bucket.name, fileName)))
      ) {
        return { kind: 'unavailable' }
      }
    }
  }

  if (matches.size === 0) {
    return { kind: 'missing' }
  }
  return matches.size === 1
    ? { kind: 'found', transcriptPath: [...matches][0]! }
    : { kind: 'unavailable', error: new Error('ambiguous-claude-transcript') }
}
