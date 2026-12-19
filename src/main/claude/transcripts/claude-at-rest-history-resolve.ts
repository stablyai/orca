// Resolves an admitted Claude session JSONL strictly inside the conversation's own profile and project.

import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { claudeProjectBuckets } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { isMissingTranscriptPathError } from '../../ai-vault/discovery/session-path-absence'
import type { AtRestHistoryResolveResult } from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'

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
  for (const bucket of claudeProjectBuckets(cwd)) {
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
