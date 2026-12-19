import {
  CLAUDE_PROJECT_CWD_REVISION,
  claudeProjectBuckets,
  claudeTranscriptBucketName
} from '../scanners/claude/claude-project-dir-encoding'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { parsePersistedSidecar } from './session-sidecar-stat'
import {
  mergeSkippedTranscriptRecords,
  type SkippedTranscriptRecord
} from '../transcripts/session-transcript-record-budget'
import type { PersistedSessionParseCacheEntry } from './session-parse-cache-store'

// Keep dependency metadata in the existing sidecar JSON. Older readers see no sidecar for revision-only rows.
export function serializeSessionDependencies(
  entry: PersistedSessionParseCacheEntry
): string | null {
  const { sidecar, contentRevision, manifestDigest } = entry
  if (contentRevision !== undefined || manifestDigest !== undefined) {
    return JSON.stringify({ sidecar, contentRevision, manifestDigest })
  }
  return sidecar === undefined ? null : JSON.stringify(sidecar)
}

export function parsePersistedSessionParseCacheRow(
  item: unknown
): [string, PersistedSessionParseCacheEntry] | null {
  if (!Array.isArray(item) || item.length !== 2) {
    return null
  }
  const [path, entry]: unknown[] = item
  if (typeof path !== 'string' || !isRecord(entry)) {
    return null
  }
  const { mtimeMs, sizeBytes, platform, session } = entry
  if (
    typeof mtimeMs !== 'number' ||
    (sizeBytes !== null && typeof sizeBytes !== 'number') ||
    typeof platform !== 'string' ||
    (session !== null && !isRecord(session))
  ) {
    return null
  }
  const sidecar = parsePersistedSidecar(entry.sidecar)
  const dependencies = isRecord(entry.sidecar) ? entry.sidecar : undefined
  const contentRevision = dependencies?.contentRevision
  const manifestDigest = dependencies?.manifestDigest
  const skippedRecords: SkippedTranscriptRecord[] = []
  if (entry.skippedRecords !== undefined) {
    if (!Array.isArray(entry.skippedRecords)) {
      return null
    }
    for (const record of entry.skippedRecords) {
      if (
        !isRecord(record) ||
        typeof record.byteOffset !== 'number' ||
        !Number.isSafeInteger(record.byteOffset) ||
        record.byteOffset < 0 ||
        typeof record.approximateBytes !== 'number' ||
        !Number.isSafeInteger(record.approximateBytes) ||
        record.approximateBytes <= 0
      ) {
        return null
      }
      skippedRecords.push({
        byteOffset: record.byteOffset,
        approximateBytes: record.approximateBytes
      })
    }
  }
  // A previous Orca build may have replaced a repaired row with its original working directory.
  if (
    session?.agent === 'claude' &&
    contentRevision !== CLAUDE_PROJECT_CWD_REVISION &&
    typeof session.cwd === 'string' &&
    /\.jsonl$/i.test(path)
  ) {
    const bucket = claudeTranscriptBucketName(path)
    if (bucket && !claudeProjectBuckets(session.cwd).has(bucket)) {
      return null
    }
  }
  return [
    path,
    {
      mtimeMs,
      sizeBytes,
      ...(typeof manifestDigest === 'string' && /^[0-9a-f]{64}$/.test(manifestDigest)
        ? { manifestDigest }
        : {}),
      ...(typeof contentRevision === 'number' && Number.isSafeInteger(contentRevision)
        ? { contentRevision }
        : {}),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only ever compared for equality with process.platform, so an unknown value is a miss, not a misuse.
      platform: platform as NodeJS.Platform,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written only from AiVaultSession values by this build or one with the same schema version; a semantics change bumps the version and drops the rows.
      session: session as AiVaultSession | null,
      skippedRecords: mergeSkippedTranscriptRecords([], skippedRecords),
      ...(sidecar === undefined ? {} : { sidecar })
    }
  ]
}
