import { isVibeUnifiedSessionPath } from '../../../shared/ai-vault/session-display/vibe-unified-session-path'
import { dirname, join } from 'node:path'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { buildAiVaultResumeCommand } from '../../../shared/ai-vault/resume/ai-vault-resume-command'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import { wslGatedReadFile } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { aiVaultSessionRowId } from '../parsing/session-scanner-accumulator'
import { parseJsonObject } from '../parsing/session-json-object'
import { isMissingTranscriptPathError } from '../discovery/session-path-absence'
import { generatedSessionTitle } from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import {
  readCursorChatMeta,
  wasCursorChatMetaRefused
} from '../scanners/cursor/session-scanner-cursor-chat-meta'
import { splitOpenCodeSqliteCandidate } from '../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { isCursorAcpSessionStorePath } from '../../../shared/ai-vault/session-display/cursor-acp-session-path'
import { isOrcaJournalSessionPath } from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import { devinSessionsIndexForSidecar } from '../scanners/devin/session-scanner-devin-db'
import { enrichDroidSessionFromSettings } from '../scanners/droid/session-scanner-droid-settings'
import { vibeMetaFields } from '../scanners/mistral-vibe/session-scanner-vibe-meta'
import { enrichGrokAgentHostSession } from '../scanners/grok/session-scanner-grok-agent-host-metadata'
import { grokAgentHostMetadataPath } from '../scanners/grok/session-scanner-grok-agent-host-paths'
import type { SessionSidecarObservation } from './session-sidecar-stat'
import type { SessionFileCandidate } from '../session-scanner-types'

/** The sidecar-enriched fold, plus whether the sidecar was unreadable so the next scan retries. */
export type SidecarEnrichment = {
  session: AiVaultSession | null
  /** Keep unreadable sidecars unknown so later scans retry. */
  refused: boolean
}

// Re-enrichment changes only these fields; retain other cached metadata and no-op identity.
export function reuseUnchangedSidecarSession(
  previous: AiVaultSession | null,
  next: AiVaultSession | null
): AiVaultSession | null {
  if (!previous || !next) {
    return next
  }
  if (
    previous.sessionId === next.sessionId &&
    previous.id === next.id &&
    previous.title === next.title &&
    previous.cwd === next.cwd &&
    previous.branch === next.branch &&
    previous.createdAt === next.createdAt &&
    previous.updatedAt === next.updatedAt &&
    previous.resumeCommand === next.resumeCommand &&
    previous.model === next.model &&
    previous.totalTokens === next.totalTokens
  ) {
    return previous
  }
  return {
    ...previous,
    sessionId: next.sessionId,
    id: next.id,
    title: next.title,
    cwd: next.cwd,
    branch: next.branch,
    createdAt: next.createdAt,
    updatedAt: next.updatedAt,
    resumeCommand: next.resumeCommand,
    model: next.model,
    totalTokens: next.totalTokens
  }
}

export function sidecarEnrichesWithoutReparse(candidate: SessionFileCandidate): boolean {
  if (isOrcaJournalSessionPath(candidate.file.path)) {
    return false
  }
  return (
    (candidate.agent === 'cursor' && !isCursorAcpSessionStorePath(candidate.file.path)) ||
    (candidate.agent === 'grok' && grokAgentHostMetadataPath(candidate.file.path) !== undefined) ||
    (candidate.agent === 'devin' &&
      splitOpenCodeSqliteCandidate(candidate.file.path, 'devin') === null) ||
    candidate.agent === 'droid' ||
    // A unified session's sidecar names its transcript, so a change there needs a reparse.
    (candidate.agent === 'mistral-vibe' && !isVibeUnifiedSessionPath(candidate.file.path))
  )
}

export async function enrichSessionFromSidecar(
  candidate: SessionFileCandidate,
  foldSession: AiVaultSession | null,
  platform: NodeJS.Platform,
  signal?: AbortSignal
): Promise<SidecarEnrichment> {
  if (isOrcaJournalSessionPath(candidate.file.path)) {
    return { session: foldSession, refused: false }
  }
  if (candidate.agent === 'devin') {
    if (splitOpenCodeSqliteCandidate(candidate.file.path, 'devin') !== null) {
      return { session: foldSession, refused: false }
    }
    return enrichDevinSessionFromDb(candidate.file.sidecar, foldSession, platform)
  }
  if (candidate.agent === 'mistral-vibe') {
    return enrichVibeSessionFromMeta(candidate, foldSession, platform, signal)
  }
  if (candidate.agent === 'droid') {
    return enrichDroidSessionFromSettings(foldSession, candidate.file.path, signal)
  }
  if (candidate.agent === 'grok' && grokAgentHostMetadataPath(candidate.file.path)) {
    return enrichGrokAgentHostSession(foldSession, platform, signal, candidate.file.sidecar)
  }
  if (candidate.agent !== 'cursor' || !foldSession) {
    return { session: foldSession, refused: false }
  }
  // Its meta.json is the row's only source, read by every parse.
  if (isCursorAcpSessionStorePath(candidate.file.path)) {
    return { session: foldSession, refused: false }
  }
  const meta = await readCursorChatMeta(candidate.file.path, signal)
  if (!meta) {
    return {
      session: foldSession,
      refused: wasCursorChatMetaRefused(candidate.file.path)
    }
  }
  return {
    session: mergeCursorChatMeta(foldSession, meta, platform),
    refused: false
  }
}

/** Fills only what the transcript never recorded; its own records always win. */
export function mergeCursorChatMeta(
  session: AiVaultSession,
  meta: {
    title: string | null
    cwd: string | null
    createdAt: string | null
    updatedAt: string | null
  },
  platform: NodeJS.Platform
): AiVaultSession {
  const named = session.title !== generatedSessionTitle(session.agent, session.sessionId)
  const cwd = session.cwd ?? meta.cwd
  const merged: AiVaultSession = {
    ...session,
    title: named ? session.title : (meta.title ?? session.title),
    cwd,
    createdAt: session.createdAt ?? meta.createdAt,
    updatedAt: session.updatedAt ?? meta.updatedAt
  }
  if (cwd === session.cwd) {
    return merged
  }
  return {
    ...merged,
    resumeCommand: buildAiVaultResumeCommand({
      agent: merged.agent,
      sessionId: merged.sessionId,
      resumeFilePath: merged.filePath,
      cwd,
      platform
    })
  }
}

/** Vibe's meta.json carries the full session id, title, cwd, branch, model, tokens and
 *  timestamps; merge them onto the saved fold so a sidecar-only change does not re-read the
 *  whole transcript. A fold cached with the short directory id converges to the full id once
 *  meta.json appears. */
async function enrichVibeSessionFromMeta(
  candidate: SessionFileCandidate,
  foldSession: AiVaultSession | null,
  platform: NodeJS.Platform,
  signal?: AbortSignal
): Promise<SidecarEnrichment> {
  if (!foldSession) {
    return { session: foldSession, refused: false }
  }
  // try/catch, not .catch: with an already-aborted signal the read throws synchronously.
  let content: string | null | undefined
  try {
    content = await wslGatedReadFile(
      join(dirname(candidate.file.path), 'meta.json'),
      'utf-8',
      'scan',
      signal
    )
  } catch (error) {
    // A cancelled scan unwinds; it is not an unreadable sidecar to retry later.
    throwIfAiVaultScanCancelled(signal)
    content = isMissingTranscriptPathError(error) ? null : undefined
  }
  if (content === null) {
    return { session: foldSession, refused: false }
  }
  // Keep unreadable or corrupt sidecars unknown so the next scan retries enrichment.
  if (content === undefined) {
    return { session: foldSession, refused: true }
  }
  const meta = parseJsonObject(content)
  if (!meta) {
    return { session: foldSession, refused: true }
  }
  const fields = vibeMetaFields(meta)
  const sessionId = fields.sessionId ?? foldSession.sessionId
  const id =
    sessionId === foldSession.sessionId
      ? foldSession.id
      : aiVaultSessionRowId(
          foldSession.executionHostId,
          foldSession.agent,
          sessionId,
          foldSession.filePath
        )
  // A title generated from the old short id regenerates from the full one.
  let title = fields.title ?? foldSession.title
  if (
    fields.title == null &&
    sessionId !== foldSession.sessionId &&
    foldSession.title === generatedSessionTitle(foldSession.agent, foldSession.sessionId)
  ) {
    title = generatedSessionTitle(foldSession.agent, sessionId)
  }
  const cwd = fields.cwd ?? foldSession.cwd
  const merged: AiVaultSession = {
    ...foldSession,
    sessionId,
    id,
    title,
    cwd,
    branch: fields.branch ?? foldSession.branch,
    createdAt: Number.isFinite(fields.startMs)
      ? new Date(fields.startMs).toISOString()
      : foldSession.createdAt,
    updatedAt: Number.isFinite(fields.endMs)
      ? new Date(fields.endMs).toISOString()
      : foldSession.updatedAt,
    model: fields.model ?? foldSession.model,
    totalTokens: fields.totalTokens ?? foldSession.totalTokens
  }
  return {
    session:
      cwd === foldSession.cwd && sessionId === foldSession.sessionId
        ? merged
        : {
            ...merged,
            resumeCommand: buildAiVaultResumeCommand({
              agent: merged.agent,
              sessionId,
              resumeFilePath: merged.filePath,
              cwd,
              platform
            })
          },
    refused: false
  }
}

/** Devin’s shared index also determines membership: hidden rows suppress their sessions. */
function enrichDevinSessionFromDb(
  sidecar: SessionSidecarObservation | undefined,
  foldSession: AiVaultSession | null,
  platform: NodeJS.Platform
): SidecarEnrichment {
  if (!foldSession) {
    return { session: foldSession, refused: false }
  }
  const { index, unreadable } = devinSessionsIndexForSidecar(sidecar)
  if (!index) {
    // Keep unreadable sidecars unknown so the next scan retries enrichment.
    return { session: foldSession, refused: unreadable }
  }
  const row = index.get(foldSession.sessionId)
  if (!row) {
    return { session: foldSession, refused: false }
  }
  if (row.hidden) {
    return { session: null, refused: false }
  }
  const merged = mergeCursorChatMeta(
    foldSession,
    {
      title: row.title,
      cwd: row.workingDirectory,
      createdAt: row.createdAt,
      updatedAt: row.lastActivityAt
    },
    platform
  )
  return {
    session:
      foldSession.model === null && row.model !== null ? { ...merged, model: row.model } : merged,
    refused: false
  }
}
