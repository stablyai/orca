// Resolves an admitted Claude session JSONL strictly inside the conversation's own profile and project.

import { lstat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  encodeClaudeProjectPath,
  encodeClaudeProjectPaths
} from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { isMissingTranscriptPathError } from '../../ai-vault/discovery/session-path-absence'
import type { AtRestHistoryResolveResult } from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'

const BUCKET_LIMIT = 200

function projectBuckets(cwd: string): Set<string> {
  const encodedPaths = encodeClaudeProjectPaths(cwd)
  const buckets = new Set(encodedPaths)
  if (encodedPaths.every((path) => path.length <= BUCKET_LIMIT)) {
    return buckets
  }
  const native = cwd.replaceAll('/', sep).replace(sep === '/' ? /\/+$/ : /\\+$/, '')
  for (const path of new Set([cwd, cwd.normalize('NFC'), native, native.normalize('NFC')])) {
    const encoded = encodeClaudeProjectPath(path)
    if (encoded.length > BUCKET_LIMIT) {
      // Claude truncates the encoded name but hashes the original UTF-16 path.
      let hash = 0
      for (let i = 0; i < path.length; i++) {
        hash = (31 * hash + path.charCodeAt(i)) | 0
      }
      buckets.add(`${encoded.slice(0, BUCKET_LIMIT)}-${Math.abs(hash).toString(36)}`)
    }
  }
  return buckets
}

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
  let transcriptPath: string | undefined
  for (const bucket of projectBuckets(cwd)) {
    const dir = join(projectsDir, bucket)
    const directory = await lstatEntry(dir, 'directory', signal, assertCurrent)
    if (directory === 'missing') {
      continue
    }
    if (directory === 'unavailable') {
      return { kind: 'unavailable' }
    }
    const candidate = join(dir, fileName)
    const file = await lstatEntry(candidate, 'file', signal, assertCurrent)
    if (file === 'unavailable' || (file === 'match' && transcriptPath)) {
      return { kind: 'unavailable' }
    }
    if (file === 'match') {
      transcriptPath = candidate
    }
  }
  return transcriptPath ? { kind: 'found', transcriptPath } : { kind: 'missing' }
}
