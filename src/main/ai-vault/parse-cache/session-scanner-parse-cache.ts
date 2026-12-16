import { isOrcaJournalSessionPath } from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../scan-lifecycle/ai-vault-scan-cancellation'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { inSessionParseFileLane } from './session-parse-file-lane'
import {
  activeAntigravityScanTitle,
  activeAntigravityWorkspaceResolver
} from '../scanners/antigravity/antigravity-workspace-scan'
import { countSubagentTranscripts } from '../scanners/claude/session-scanner-subagent-transcripts'
import { countOmpSubagentTranscripts } from '../scanners/omp/session-scanner-omp-subagent-transcripts'
import { fileVersionStamp, type SessionFileCandidate } from '../session-scanner-types'
import { resumableStateFactoryFor } from './session-resume-state-factories'
import { persistResumePoint, restoreResumePoint } from './session-resume-points'
import { refreshCachedCodexTitle } from '../scanners/codex/session-scanner-codex-cached-title'
import {
  getSessionParseCacheEntry,
  noteSessionParseCacheListed,
  sessionParseCacheKey,
  storeSessionParseCacheEntry,
  type SessionParseCacheEntry
} from './session-parse-cache-store'
import { cachedKimiPreview } from './kimi-session-preview'
import { sidecarUnchanged } from './session-sidecar-stat'
import {
  mergeSkippedTranscriptRecords,
  type SkippedTranscriptRecord
} from '../transcripts/session-transcript-record-budget'
import {
  enrichSessionFromSidecar,
  reuseUnchangedSidecarSession,
  sidecarEnrichesWithoutReparse,
  type SidecarEnrichment
} from './session-scanner-sidecar-enrichment'
import { hasTranscriptConsumers } from '../transcripts/session-transcript-consumers'
import {
  readResumableTranscript,
  readWholeTranscript,
  requestWholeTranscriptRead,
  type TranscriptReadStats
} from '../transcripts/session-transcript-reader'
import { readOrcaJournalTranscript } from '../scanners/orca-journal/session-scanner-orca-journal-reader'

export type SessionParseStats = TranscriptReadStats & {
  reused: number
}

export function createSessionParseStats(): SessionParseStats {
  return {
    reused: 0,
    incremental: 0,
    fullParses: 0,
    earlyStopped: 0,
    bytesRead: 0
  }
}

/** History owns this stat-keyed cursor; returns the lane-selected cache key alongside the row. */
export async function parseAgentSessionFileCachedWithKey(
  candidate: SessionFileCandidate,
  platform: NodeJS.Platform,
  stats?: SessionParseStats,
  requireRead?: SessionParseReadRequirement,
  signal?: AbortSignal,
  indexing = false,
  listed = false
): Promise<{ key: string; session: AiVaultSession | null }> {
  // Serialize lookup/read/store because overlapping parses share a resume point and message channel.
  return inSessionParseFileLane(
    candidate.file.path,
    () => parseCachedInLane(candidate, platform, stats, requireRead, signal, indexing, listed),
    signal
  )
}

/** History owns this stat-keyed cursor; transcript consumers track their own read coverage. */
export async function parseAgentSessionFileCached(
  candidate: SessionFileCandidate,
  platform: NodeJS.Platform,
  stats?: SessionParseStats,
  requireRead?: SessionParseReadRequirement,
  signal?: AbortSignal,
  indexing = false
): Promise<AiVaultSession | null> {
  return (
    await parseAgentSessionFileCachedWithKey(
      candidate,
      platform,
      stats,
      requireRead,
      signal,
      indexing
    )
  ).session
}

/** Enforce in the path lane: any forbids unchanged reuse; whole requires reading from zero. */
export type SessionParseReadRequirement = 'any' | 'whole'

function sessionParseCacheCoversTranscript(
  candidate: SessionFileCandidate,
  key: string,
  platform: NodeJS.Platform
): boolean {
  const { file } = candidate
  const stamp = fileVersionStamp(file)
  const entry = getSessionParseCacheEntry(key)
  return (
    entry !== undefined &&
    entry.platform === platform &&
    entry.mtimeMs === file.mtimeMs &&
    (file.contentRevision === undefined || entry.contentRevision === file.contentRevision) &&
    (file.manifestDigest === undefined ||
      entry.manifestDigest === undefined ||
      file.manifestDigest === entry.manifestDigest) &&
    (entry.sizeBytes === null || stamp === undefined || entry.sizeBytes === stamp)
  )
}

async function parseCachedInLane(
  candidate: SessionFileCandidate,
  platform: NodeJS.Platform,
  stats?: SessionParseStats,
  requireRead?: SessionParseReadRequirement,
  signal?: AbortSignal,
  indexing = false,
  listed = false
): Promise<{ key: string; session: AiVaultSession | null }> {
  const { file } = candidate
  const key = sessionParseCacheKey(candidate.agent, file.path)
  if (listed) {
    noteSessionParseCacheListed(key)
  }
  const forceWholeRead =
    requireRead === 'whole' ||
    (requireRead === 'any' && sessionParseCacheCoversTranscript(candidate, key, platform))
  // Kimi has no append cursor to discard. Keep the last preview until its wire read succeeds.
  const discard = forceWholeRead && candidate.agent !== 'kimi'
  if (discard) {
    requestWholeTranscriptRead(file.path)
  }
  // Not looked up again after a forced read: a failed database delete would hand the row back.
  const entry = discard ? undefined : getSessionParseCacheEntry(key)

  if (
    !forceWholeRead &&
    entry !== undefined &&
    sessionParseCacheCoversTranscript(candidate, key, platform)
  ) {
    if (sidecarUnchanged(entry.sidecar, file.sidecar)) {
      return { key, session: await reuseCachedSession(candidate, key, entry, stats, signal) }
    }
    // Metadata-only sidecar changes can merge onto the saved fold without rereading the transcript.
    if (sidecarEnrichesWithoutReparse(candidate) && entry.foldSession !== undefined) {
      const enriched = await enrichSessionFromSidecar(
        candidate,
        entry.foldSession,
        platform,
        signal
      )
      throwIfAiVaultScanCancelled(signal)
      const session = reuseUnchangedSidecarSession(entry.session, enriched.session)
      storeSessionParseCacheEntry(key, {
        ...entry,
        session,
        sidecar: enriched.refused ? 'unknown' : file.sidecar
      })
      if (stats) {
        stats.reused++
      }
      return { key, session }
    }
  }

  let enriched: SidecarEnrichment = { session: null, refused: false }
  const sessionForConsumers = async (
    session: AiVaultSession | null
  ): Promise<AiVaultSession | null> => {
    enriched = await enrichSessionFromSidecar(candidate, session, platform, signal)
    const resolver =
      hasTranscriptConsumers() && enriched.session && candidate.antigravityHistoryPath
        ? activeAntigravityWorkspaceResolver()
        : undefined
    if (!resolver || !enriched.session || !candidate.antigravityHistoryPath) {
      return enriched.session
    }
    try {
      let resolved = await resolver.enrich(enriched.session, candidate.antigravityHistoryPath)
      const title = await activeAntigravityScanTitle()?.(
        resolved.sessionId,
        candidate.antigravityHistoryPath
      )
      if (title) {
        resolved = { ...resolved, title, titleKind: 'named' }
      }
      return resolved
    } catch (error) {
      throwIfAiVaultScanCancelled(signal)
      if (error instanceof Error && error.name === 'AbortError') {
        throw error
      }
      // Keep readable transcripts indexed while transient metadata failures retry via backfill.
      return enriched.session
    }
  }
  const stateFactory = resumableStateFactoryFor(candidate)
  if (stateFactory) {
    const cachedResume = entry?.platform === platform ? entry.resume : null
    const read = await readResumableTranscript({
      candidate,
      platform,
      // A restarted scanner has no in-memory fold; a forced whole read must not resume one.
      resume:
        cachedResume ??
        (forceWholeRead ? null : await restoreResumePoint(candidate, key, entry, signal)),
      stateFactory,
      stats,
      signal,
      sessionForConsumers,
      indexing
    })
    storeSessionParseCacheEntry(key, {
      agent: candidate.agent,
      mtimeMs: file.mtimeMs,
      sizeBytes: fileVersionStamp(file) ?? null,
      platform,
      session: enriched.session,
      // Preserve transcript work while refused sidecars stay unknown for a metadata-only retry.
      sidecar: enriched.refused ? 'unknown' : file.sidecar,
      foldSession: read.session,
      resume: read.resume
    })
    await persistResumePoint(candidate, key, read.resume, signal)
    return { key, session: enriched.session }
  }

  let incomplete = false
  let skippedRecords: SkippedTranscriptRecord[] = []
  const session = isOrcaJournalSessionPath(file.path)
    ? await readOrcaJournalTranscript({
        candidate,
        platform,
        allowResume: requireRead !== 'whole',
        stats,
        signal,
        sessionForConsumers,
        indexing
      })
    : await readWholeTranscript({
        candidate,
        platform,
        stats,
        signal,
        sessionForConsumers,
        indexing,
        onIncomplete: () => {
          incomplete = true
        },
        onSkippedRecords: (records) => {
          skippedRecords = mergeSkippedTranscriptRecords([], records)
        }
      })
  if (incomplete && candidate.agent === 'kimi') {
    return { key, session: cachedKimiPreview(candidate, platform) ?? enriched.session }
  }
  storeSessionParseCacheEntry(key, {
    agent: candidate.agent,
    contentRevision: file.contentRevision,
    manifestDigest: file.manifestDigest,
    mtimeMs: file.mtimeMs,
    sizeBytes: fileVersionStamp(file) ?? null,
    platform,
    session: enriched.session,
    sidecar: enriched.refused ? 'unknown' : file.sidecar,
    foldSession: session,
    resume: null,
    skippedRecords
  })
  return { key, session: enriched.session }
}

async function reuseCachedSession(
  candidate: SessionFileCandidate,
  key: string,
  entry: SessionParseCacheEntry,
  stats?: SessionParseStats,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  if (stats) {
    stats.reused++
  }
  let session = entry.session
  const isJournal = isOrcaJournalSessionPath(candidate.file.path)
  // Zero-turn parents may never change again; recount late subagent transcripts outside the cached file signature.
  if (session && session.messageCount === 0 && !isJournal) {
    const subagentTranscriptCount =
      session.agent === 'claude'
        ? await countSubagentTranscripts(candidate.file.path, signal)
        : session.agent === 'omp'
          ? await countOmpSubagentTranscripts(candidate.file.path, signal)
          : null
    if (
      subagentTranscriptCount !== null &&
      subagentTranscriptCount !== session.subagentTranscriptCount
    ) {
      session = { ...session, subagentTranscriptCount }
    }
  }
  // Index titles can change independently of the transcript signature.
  if (session && candidate.agent === 'codex' && !isJournal) {
    session = await waitForAiVaultScan(refreshCachedCodexTitle(candidate, session), signal)
  }
  throwIfAiVaultScanCancelled(signal)
  // An unchanged row needs no store: a row the hot tier evicted meanwhile would look new and be rewritten.
  if (session !== entry.session) {
    storeSessionParseCacheEntry(key, { ...entry, session })
  }
  return session
}
