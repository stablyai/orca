import type {
  OrchestrationWorkerReadResult,
  OrchestrationWorkerReadSource
} from '../../../../../../../shared/orchestration/workers/orchestration-worker-output'
import type { PtyLivenessVerdict } from '../../../../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type {
  WorkerTerminalArchiveRow,
  WorkerTerminalResourceRow
} from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import {
  deriveWorkerOutputReferenceFromSavedState,
  isWorkerOutputReference,
  readWorkerOutputReference,
  type WorkerTerminalTailArchive,
  type WorkerTranscriptSnapshotArchive
} from '../../../../../orchestration/workers/archives/worker-output-archive'
import { inspectWorkerTerminal } from '../observation/worker-observation'
import { readWorkerOutputFromReference, type ReleasedWorkerReadArgs } from './worker-original-read'
import { pageWorkerTranscriptMessages } from '../../../../../orchestration/workers/transcripts/worker-transcript-payload'
import {
  createWorkerOutputSourceIdentity,
  decodeWorkerOutputCursor,
  encodeWorkerOutputCursor
} from '../../../../../orchestration/workers/transcripts/worker-output-cursor'
import type { StructuredWorkerIdentity } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import type { WorkerStructuredJournalArchive } from '../../../../../orchestration/workers/archives/structured-worker-journal-archive'
import { readArchivedStructuredJournal } from '../../structured-workers/orchestration-structured-worker-lifecycle'

const ARCHIVED_TERMINAL_PAGE_LINES = 2_000

type WorkerArchiveReadRequest = Omit<ReleasedWorkerReadArgs, 'resource' | 'liveness'> & {
  resource: WorkerTerminalResourceRow
  prefetchedArchive?: WorkerTerminalArchiveRow | null
}

export async function readReleasingOrReleasedWorkerOutput(
  args: WorkerArchiveReadRequest & { runtime: OrcaRuntimeService }
): Promise<OrchestrationWorkerReadResult> {
  const { runtime, ...request } = args
  const { resource } = request
  // Archive capture is not close evidence; recheck the execution host while releasing.
  let liveness: 'live' | 'unverifiable' | 'exited' =
    resource.release_state === 'released' ? 'exited' : 'unverifiable'
  if (resource.release_state === 'releasing') {
    const observed = await inspectWorkerTerminal(runtime, request.db, request.dispatchId)
    liveness =
      observed.status === 'live' ? 'live' : observed.status === 'exited' ? 'exited' : 'unverifiable'
  }
  if (isStructuredWorkerHandle(resource.terminal_handle)) {
    // A released chat's history is read from its closed session, which needs the host after a restart.
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  }
  return readArchivedWorkerOutput({ ...request, liveness })
}

/** Reads output for a settled PTY worker whose terminal disappeared without mutating its custody row. */
export async function readSettledMissingWorkerOutput(
  request: WorkerArchiveReadRequest
): Promise<OrchestrationWorkerReadResult | null> {
  const archive =
    request.prefetchedArchive !== undefined
      ? request.prefetchedArchive
      : request.db.terminalArchives.getWorkerTerminalArchive(request.dispatchId)
  if (archive) {
    if (
      request.source === 'terminal' &&
      (archive.kind !== 'terminal_tail' || isWorkerOutputReference(archive))
    ) {
      return null
    }
    return readArchivedWorkerOutput({ ...request, liveness: 'unverifiable' })
  }
  if (request.source === 'terminal') {
    return null
  }
  const saved = deriveWorkerOutputReferenceFromSavedState({ resource: request.resource })
  if (saved.status !== 'captured') {
    return null
  }
  return readWorkerOutputFromReference(
    { ...request, liveness: 'unverifiable' },
    saved.kind,
    saved.content
  )
}

// Serve frozen transcript/redacted-tail output after PTY exit; preserve Dispatch-scoped, source-pinned cursors.
export async function readArchivedWorkerOutput(args: {
  db: OrchestrationDb
  dispatchId: string
  workerState: string
  resource: Pick<WorkerTerminalResourceRow, 'id' | 'terminal_handle' | 'release_state'>
  source?: OrchestrationWorkerReadSource
  cursor?: string | number
  limit?: number
  /** Process evidence is separate from the fact that output was archived. */
  liveness?: PtyLivenessVerdict['status']
  prefetchedArchive?: WorkerTerminalArchiveRow | null
  prefetchedStructuredIdentity?: StructuredWorkerIdentity | null
}): Promise<OrchestrationWorkerReadResult> {
  const archive =
    args.prefetchedArchive !== undefined
      ? args.prefetchedArchive
      : args.db.terminalArchives.getWorkerTerminalArchive(args.dispatchId)
  if (!archive) {
    throw new OrchestrationError(
      'archive_unavailable',
      `Dispatch ${args.dispatchId} was released without a preserved output archive.`
    )
  }
  // Releases now record where the original lives; rows from before keep the copy read below.
  if (isWorkerOutputReference(archive)) {
    return readWorkerOutputFromReference(args, archive.kind, readWorkerOutputReference(archive))
  }
  if (archive.kind === 'structured_journal') {
    if (args.source === 'terminal') {
      throw new OrchestrationError(
        'archive_unavailable',
        `Dispatch ${args.dispatchId} preserved transcript output only; terminal output was released.`
      )
    }
    return readArchivedStructuredJournal({
      dispatchId: args.dispatchId,
      workerState: args.workerState,
      resourceId: args.resource.id,
      createdAt: archive.created_at,
      releaseState: args.resource.release_state,
      archive: JSON.parse(archive.content) as WorkerStructuredJournalArchive,
      ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
      ...(args.limit === undefined ? {} : { limit: args.limit })
    })
  }
  if (archive.kind === 'transcript_pin') {
    if (args.source === 'terminal') {
      throw new OrchestrationError(
        'archive_unavailable',
        `Dispatch ${args.dispatchId} preserved transcript output only; terminal output was released.`
      )
    }
    return readFrozenTranscript(
      args,
      archive,
      JSON.parse(archive.content) as WorkerTranscriptSnapshotArchive
    )
  }
  if (args.source === 'transcript') {
    throw new OrchestrationError(
      'transcript_required',
      `Structured output is unavailable for released Dispatch ${args.dispatchId}: the archive holds terminal output only.`
    )
  }
  return readArchivedTerminalTail(args, archive)
}

function readFrozenTranscript(
  args: Parameters<typeof readArchivedWorkerOutput>[0],
  archive: WorkerTerminalArchiveRow,
  snapshot: WorkerTranscriptSnapshotArchive
): OrchestrationWorkerReadResult {
  const cursor = decodeWorkerOutputCursor(args.cursor, args.dispatchId)
  const sourceIdentity = createWorkerOutputSourceIdentity([
    'released-transcript-snapshot',
    args.resource.id,
    snapshot.processIncarnation,
    archive.created_at
  ])
  if (
    cursor &&
    (cursor.source !== 'transcript' ||
      cursor.position > snapshot.messages.length ||
      cursor.sourceIdentity !== sourceIdentity)
  ) {
    throw sourceChanged()
  }
  const page = pageWorkerTranscriptMessages({
    messages: snapshot.messages,
    start: cursor?.position,
    limit: args.limit,
    alreadyBounded: true
  })
  const end = page.end
  const nextCursor = encodeWorkerOutputCursor(args.dispatchId, 'transcript', sourceIdentity, end)
  const status = archivedStatus(args)
  const snapshotClipping = snapshot.clipping ?? (snapshot.limited ? ['archive_message_limit'] : [])
  const clipping = [...(page.limited ? ['message_limit'] : []), ...snapshotClipping]
  return {
    dispatchId: args.dispatchId,
    source: 'transcript',
    sourceIdentity,
    provider: snapshot.agent,
    transcript: {
      messages: page.messages,
      nextCursor,
      limited: snapshot.limited || page.limited,
      hasMore: end < snapshot.messages.length,
      returnedMessageCount: page.messages.length
    },
    cursor: nextCursor,
    status,
    fallbackReason: null,
    sourceExact: true,
    contentComplete: !(snapshot.limited || page.limited),
    ...(clipping.length > 0 ? { clipping: [...new Set(clipping)] } : {}),
    warnings: [
      ...snapshot.warnings,
      ...(snapshotClipping.some((reason) => reason !== 'transcript_payload')
        ? ['Older transcript messages were omitted from the bounded archive.']
        : [])
    ],
    archived: true
  }
}

function readArchivedTerminalTail(
  args: Parameters<typeof readArchivedWorkerOutput>[0],
  archive: WorkerTerminalArchiveRow
): OrchestrationWorkerReadResult {
  const content = JSON.parse(archive.content) as WorkerTerminalTailArchive
  const cursor = decodeWorkerOutputCursor(args.cursor, args.dispatchId)
  const sourceIdentity = createWorkerOutputSourceIdentity([
    'released-terminal',
    args.resource.id,
    archive.created_at
  ])
  if (cursor && cursor.source !== 'terminal') {
    throw sourceChanged()
  }
  if (cursor && (cursor.legacy || cursor.sourceIdentity !== sourceIdentity)) {
    throw sourceChanged()
  }
  const start = Math.min(cursor?.position ?? 0, content.lines.length)
  const pageSize = Math.max(1, Math.min(args.limit ?? ARCHIVED_TERMINAL_PAGE_LINES, 10_000))
  const end = Math.min(start + pageSize, content.lines.length)
  const tail = content.lines.slice(start, end)
  const nextCursor =
    end < content.lines.length
      ? encodeWorkerOutputCursor(args.dispatchId, 'terminal', sourceIdentity, end)
      : null
  const status = archivedStatus(args)
  return {
    dispatchId: args.dispatchId,
    source: 'terminal',
    sourceIdentity,
    terminal: {
      handle: args.resource.terminal_handle,
      status: status.terminal,
      tail,
      ...(!cursor && content.draft ? { draft: content.draft } : {}),
      truncated: content.truncated,
      nextCursor,
      returnedLineCount: tail.length
    },
    cursor: nextCursor,
    status,
    fallbackReason: content.fallbackReason ?? null,
    // An archived terminal tail is never the exact transcript source, and it is a bounded snapshot.
    sourceExact: false,
    contentComplete: false,
    ...(content.clipping ? { clipping: content.clipping } : {}),
    warnings: content.warnings,
    archived: true
  }
}

function archivedStatus(args: Parameters<typeof readArchivedWorkerOutput>[0]): {
  worker: string
  terminal: 'running' | 'exited' | 'unknown'
  liveness: PtyLivenessVerdict['status']
} {
  // Archive retention proves no exit; only a settled host-confirmed release does.
  const liveness =
    args.liveness ?? (args.resource.release_state === 'released' ? 'exited' : 'unverifiable')
  return {
    worker: args.workerState,
    terminal: liveness === 'live' ? 'running' : liveness === 'exited' ? 'exited' : 'unknown',
    liveness
  }
}

function sourceChanged(): OrchestrationError {
  return new OrchestrationError(
    'source_changed',
    'The worker output source changed. Start a fresh worker-read without the old cursor.'
  )
}
