// Resolves an admitted Claude session JSONL strictly inside the conversation's own profile and project.

import { lstat } from 'node:fs/promises'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  isWslUncPath,
  parseWslUncPath,
  windowsDrivePathToLinux,
  wslUncPathToLinux
} from '../../../shared/file-access/wsl-paths'
import { claudeProjectBuckets } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { isMissingTranscriptPathError } from '../../ai-vault/discovery/session-path-absence'
import type { AtRestHistoryResolveResult } from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { joinClaudeProjectsPath } from '../../native-chat/transcript-discovery/session-file-resolver-claude-probe'
import { wslGatedLstat } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'

// A WSL-hosted terminal encodes cwd as a guest Linux path, not the Windows/UNC spelling.
function claudeCwdBuckets(cwd: string, projectsDir: string): Set<string> {
  const wslProjects = parseWslUncPath(projectsDir)
  const linuxCwd = wslProjects
    ? (wslUncPathToLinux(cwd, wslProjects.distro) ?? windowsDrivePathToLinux(cwd))
    : null
  const buckets = new Set<string>()
  if (linuxCwd) {
    for (const bucket of claudeProjectBuckets(linuxCwd)) {
      buckets.add(bucket)
    }
  }
  for (const bucket of claudeProjectBuckets(cwd)) {
    buckets.add(bucket)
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
    info = await waitForPromiseWithSignal(
      isWslUncPath(path) ? wslGatedLstat(path, 'exact', signal) : lstat(path),
      signal
    )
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
  const projectsDir = joinClaudeProjectsPath(admittedHome, 'projects')
  const fileName = `${providerSessionId}.jsonl`
  let transcriptPath: string | undefined
  for (const bucket of claudeCwdBuckets(cwd, projectsDir)) {
    const dir = joinClaudeProjectsPath(projectsDir, bucket)
    const directory = await lstatEntry(dir, 'directory', signal, assertCurrent)
    if (directory === 'missing') {
      continue
    }
    if (directory === 'unavailable') {
      return { kind: 'unavailable' }
    }
    const candidate = joinClaudeProjectsPath(dir, fileName)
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
