import {
  isAiVaultSessionRecoverableEmpty,
  isAiVaultSessionResumableContent,
  type AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { sessionFileExecutionNamespace } from '../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { isOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { sessionSortTime } from '../../parsing/session-scanner-accumulator'

const SUBAGENT_DIR_NAME = 'subagents'
const SUBAGENT_TRANSCRIPT_PREFIX = 'agent-'

function claudeProjectsRoot(filePath: string): string | null {
  const wslPath = parseWslUncPath(filePath)
  const isWindowsPath =
    !wslPath && (/^[A-Za-z]:[\\/]/.test(filePath) || filePath.startsWith('\\\\'))
  const normalized = wslPath
    ? normalizeRuntimePathForLocalPlatform(wslPath.linuxPath, 'linux')
    : normalizeRuntimePathForLocalPlatform(filePath, isWindowsPath ? 'win32' : 'linux')
  const segments = normalized.split('/')
  if (segments.length < 3) {
    return null
  }
  const fileName = segments.at(-1) ?? ''
  const projectDir = segments.at(-2) ?? ''
  const lowerFileName = fileName.toLowerCase()
  if (
    !lowerFileName.endsWith('.jsonl') ||
    lowerFileName.startsWith(SUBAGENT_TRANSCRIPT_PREFIX) ||
    !projectDir ||
    projectDir.toLowerCase() === SUBAGENT_DIR_NAME
  ) {
    return null
  }
  const root = segments.slice(0, -2).join('/')
  if (!root || root === '/' || root === '//') {
    return null
  }
  return root
}

/** Collapses duplicate Claude transcripts sharing a sessionId across project dirs under one profile root. */
export function claudeSessionAliasKey(session: AiVaultSession): string | null {
  if (
    session.agent !== 'claude' ||
    session.subagent !== null ||
    isOrcaJournalSessionPath(session.filePath)
  ) {
    return null
  }
  const sessionId = session.sessionId.trim()
  if (!sessionId) {
    return null
  }
  const projectsRoot = claudeProjectsRoot(session.filePath)
  if (!projectsRoot) {
    return null
  }
  return `${session.executionHostId}\0${sessionFileExecutionNamespace(session.filePath)}\0${projectsRoot}\0${sessionId}`
}

function claudeContentRank(session: AiVaultSession): number {
  if (isAiVaultSessionResumableContent(session)) {
    return 2
  }
  if (isAiVaultSessionRecoverableEmpty(session)) {
    return 1
  }
  return 0
}

function finiteTimestamp(value: number): number {
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY
}

export function claudeSessionAliasBeats(candidate: AiVaultSession, best: AiVaultSession): boolean {
  const candidateRank = claudeContentRank(candidate)
  const bestRank = claudeContentRank(best)
  if (candidateRank !== bestRank) {
    return candidateRank > bestRank
  }
  const candidateTime = finiteTimestamp(sessionSortTime(candidate))
  const bestTime = finiteTimestamp(sessionSortTime(best))
  if (candidateTime !== bestTime) {
    return candidateTime > bestTime
  }
  if (candidate.messageCount !== best.messageCount) {
    return candidate.messageCount > best.messageCount
  }
  const candidateModified = finiteTimestamp(Date.parse(candidate.modifiedAt))
  const bestModified = finiteTimestamp(Date.parse(best.modifiedAt))
  if (candidateModified !== bestModified) {
    return candidateModified > bestModified
  }
  if (candidate.subagentTranscriptCount !== best.subagentTranscriptCount) {
    return candidate.subagentTranscriptCount > best.subagentTranscriptCount
  }
  return candidate.filePath < best.filePath
}
