import { basename } from 'node:path'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { buildAiVaultResumeCommand } from '#shared/ai-vault/resume/ai-vault-resume-command'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { extractString } from '#shared/text/trimmed-string'
import { wslGatedReadFile } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { asRecord } from '../../parsing/session-record-fields'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { noteAiVaultScanContentRead } from '../../scan-lifecycle/ai-vault-scan-progress'
import type { SidecarEnrichment } from '../../parse-cache/session-scanner-sidecar-enrichment'
import type { SessionSidecarObservation } from '../../parse-cache/session-sidecar-stat'
import { grokAgentHostMetadataPath } from './session-scanner-grok-agent-host-paths'
import { grokSessionCwd } from './session-scanner-grok-parser'

type GrokAgentHostMetadata = {
  cwd: string | null
  title: string | null
  createdAt: string | null
  updatedAt: string | null
}

async function readMetadata(path: string, signal?: AbortSignal) {
  try {
    const content = await wslGatedReadFile(path, 'utf-8', 'scan', signal)
    noteAiVaultScanContentRead(signal, Buffer.byteLength(content))
    return asRecord(JSON.parse(content) as unknown)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (!(error instanceof WslTranscriptFsError) && isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

function millisecondsIso(value: unknown): string | null {
  const date = typeof value === 'number' && value > 0 ? new Date(value) : null
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null
}

export async function readGrokAgentHostMetaTitle(
  metaPath: string,
  sessionId: string,
  signal?: AbortSignal
): Promise<{ found: boolean; title: string | null }> {
  try {
    const record = await readMetadata(metaPath, signal)
    if (!record || record.sessionId !== sessionId) {
      return { found: false, title: null }
    }
    return {
      found: true,
      title: normalizeTitleText(extractString(record.title) ?? '')
    }
  } catch {
    return { found: false, title: null }
  }
}

export async function readGrokAgentHostMetadata(
  transcriptPath: string,
  signal?: AbortSignal
): Promise<GrokAgentHostMetadata | null> {
  const path = grokAgentHostMetadataPath(transcriptPath)
  const record = path ? await readMetadata(path, signal) : null
  if (!record || record.sessionId !== basename(transcriptPath, '.jsonl')) {
    return null
  }
  return {
    cwd: Array.isArray(record.workspacePaths)
      ? (record.workspacePaths.map(extractString).find(Boolean) ?? null)
      : null,
    title: normalizeTitleText(extractString(record.title) ?? ''),
    createdAt: millisecondsIso(record.createdAtMs),
    updatedAt: millisecondsIso(record.updatedAtMs)
  }
}

/** Scope reads metadata only, including legacy summaries, without reading the conversation. */
export async function readGrokSessionScopeCwd(
  filePath: string,
  signal?: AbortSignal,
  sidecar?: SessionSidecarObservation
) {
  if (grokAgentHostMetadataPath(filePath)) {
    if (sidecar === 'none') {
      return { cwd: null }
    }
    return { cwd: (await readGrokAgentHostMetadata(filePath, signal))?.cwd ?? null }
  }
  const content = await wslGatedReadFile(filePath, 'utf-8', 'scan', signal)
  noteAiVaultScanContentRead(signal, Buffer.byteLength(content))
  const summary = asRecord(JSON.parse(content) as unknown)
  return { cwd: summary ? grokSessionCwd(summary) : null }
}

export async function enrichGrokAgentHostSession(
  session: AiVaultSession | null,
  platform: NodeJS.Platform,
  signal?: AbortSignal,
  sidecar?: SessionSidecarObservation
): Promise<SidecarEnrichment> {
  if (!session || sidecar === 'none') {
    return { session, refused: false }
  }
  let meta: GrokAgentHostMetadata | null
  try {
    meta = await readGrokAgentHostMetadata(session.filePath, signal)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    return { session, refused: true }
  }
  if (!meta) {
    return { session, refused: false }
  }
  const cwd = meta.cwd ?? session.cwd
  const updatedAt =
    meta.updatedAt &&
    (!session.updatedAt || Date.parse(meta.updatedAt) > Date.parse(session.updatedAt))
      ? meta.updatedAt
      : session.updatedAt
  return {
    refused: false,
    session: {
      ...session,
      cwd,
      title: meta.title ?? session.title,
      ...(meta.title ? { titleKind: 'named' as const } : {}),
      createdAt: meta.createdAt ?? session.createdAt,
      updatedAt,
      resumeCommand: buildAiVaultResumeCommand({
        agent: 'grok',
        sessionId: session.sessionId,
        resumeFilePath: session.filePath,
        cwd,
        platform
      })
    }
  }
}
