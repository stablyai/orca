import { liveCodexRolloutPath } from '../../../../../../codex/history/resume/codex-rollout-layout'
import type {
  ExactWorkerProviderSession,
  OrchestrationWorkerReadFallbackReason,
  OrchestrationWorkerReadResult,
  OrchestrationWorkerReadSource
} from '#shared/orchestration/workers/orchestration-worker-output'
import type { RuntimeTerminalState } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import {
  createWorkerOutputSourceIdentity,
  decodeWorkerOutputCursor,
  encodeWorkerOutputCursor
} from '../../../../../orchestration/workers/transcripts/worker-output-cursor'
import { redactWorkerTerminalView } from '../../../../../orchestration/terminal-authority/views/worker-terminal-redaction'
import type { WorkerTranscriptReadSuccess } from '../../../../../orchestration/workers/transcripts/worker-transcript-read'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { isWslHookRelayConnectionId } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'

export async function readExactWorkerOutput(args: {
  runtime: OrcaRuntimeService
  dispatchId: string
  terminalHandle: string
  workerState: string
  terminalStatus: RuntimeTerminalState
  terminalLiveness?: 'live' | 'unverifiable' | 'exited'
  attachedAt: string
  source?: OrchestrationWorkerReadSource
  cursor?: string | number
  limit?: number
}): Promise<OrchestrationWorkerReadResult> {
  const source = args.source ?? 'auto'
  const cursor = decodeWorkerOutputCursor(args.cursor, args.dispatchId)
  assertCursorSourceMatchesRequest(cursor?.source, source)

  if (cursor?.source === 'terminal' || source === 'terminal') {
    return readTerminalOutput(args, cursor)
  }

  const observedAfter = orchestrationTimestampToMs(args.attachedAt)
  const session = args.runtime.parts.workers.getExactWorkerProviderSession(
    args.terminalHandle,
    observedAfter
  )
  if (!session) {
    if (cursor?.source === 'transcript') {
      throw sourceChanged()
    }
    return fallbackOrThrow(args, 'session_not_reported')
  }
  const isWslSession = isWslHookRelayConnectionId(session.connectionId)
  if (isWslSession && !session.wslDistro) {
    return fallbackOrThrow(args, 'remote_capability_unavailable')
  }
  // Why: this process serves no SSH filesystem, so an SSH worker's transcript is unreachable.
  if (session.connectionId && !isWslSession) {
    return fallbackOrThrow(args, 'remote_capability_unavailable')
  }
  if (cursor?.source === 'transcript' && !cursor.boundaryCheckpoint) {
    throw sourceChanged()
  }
  // The reader carries every provider's transcript decoders; load it on the first read.
  const { readWorkerTranscript } =
    await import('../../../../../orchestration/workers/transcripts/worker-transcript-read')
  const transcript = await readWorkerTranscript({
    agent: session.agent,
    sessionId: session.providerSession.id,
    transcriptPath: session.providerSession.transcriptPath,
    wslDistro: session.wslDistro,
    offset: cursor?.source === 'transcript' ? cursor.position : undefined,
    expectedBoundaryCheckpoint:
      cursor?.source === 'transcript' ? (cursor.boundaryCheckpoint ?? undefined) : undefined,
    limit: args.limit
  })
  if (!transcript.ok) {
    if (transcript.reason === 'source_changed') {
      throw sourceChanged()
    }
    if (cursor?.source === 'transcript') {
      throw transcriptRequired(args.dispatchId, transcript.reason)
    }
    return fallbackOrThrow(args, transcript.reason, transcript.warnings)
  }
  const sourceIdentity = liveWorkerTranscriptIdentity(session, transcript)
  if (cursor?.source === 'transcript' && cursor.sourceIdentity !== sourceIdentity) {
    throw sourceChanged()
  }
  const sessionAfterRead = args.runtime.parts.workers.getExactWorkerProviderSession(
    args.terminalHandle,
    observedAfter
  )
  if (
    !sessionAfterRead ||
    sessionAfterRead.processIncarnation !== session.processIncarnation ||
    sessionAfterRead.agent !== session.agent ||
    sessionAfterRead.providerSession.key !== session.providerSession.key ||
    sessionAfterRead.providerSession.id !== session.providerSession.id ||
    sessionAfterRead.providerSession.transcriptPath !== session.providerSession.transcriptPath ||
    sessionAfterRead.connectionId !== session.connectionId ||
    sessionAfterRead.wslDistro !== session.wslDistro
  ) {
    throw sourceChanged()
  }
  return workerTranscriptReadResult({
    dispatchId: args.dispatchId,
    sourceIdentity,
    agent: session.agent,
    transcript,
    status: {
      worker: args.workerState,
      terminal: args.terminalStatus,
      ...(args.terminalLiveness ? { liveness: args.terminalLiveness } : {})
    }
  })
}

export function liveWorkerTranscriptIdentity(
  session: Pick<
    ExactWorkerProviderSession,
    'processIncarnation' | 'agent' | 'providerSession' | 'connectionId'
  >,
  transcript: WorkerTranscriptReadSuccess
): string {
  return createWorkerOutputSourceIdentity([
    'transcript',
    session.processIncarnation,
    session.agent,
    session.providerSession.key,
    session.providerSession.id,
    session.connectionId ?? 'local',
    // Archiving moves the rollout without changing it, so cursors must outlive the move.
    liveCodexRolloutPath(transcript.filePath),
    transcript.sourceFingerprint
  ])
}

/** A transcript page in the shape worker-read serves, with a cursor pinned to its source. */
export function workerTranscriptReadResult(args: {
  dispatchId: string
  sourceIdentity: string
  agent: AgentType
  transcript: WorkerTranscriptReadSuccess
  status: OrchestrationWorkerReadResult['status']
}): OrchestrationWorkerReadResult {
  const { transcript } = args
  const nextCursor = encodeWorkerOutputCursor(
    args.dispatchId,
    'transcript',
    args.sourceIdentity,
    transcript.nextOffset,
    transcript.boundaryCheckpoint
  )
  return {
    dispatchId: args.dispatchId,
    source: 'transcript',
    sourceIdentity: args.sourceIdentity,
    provider: args.agent,
    transcript: {
      messages: transcript.messages,
      nextCursor,
      limited: transcript.limited,
      returnedMessageCount: transcript.messages.length
    },
    cursor: nextCursor,
    status: args.status,
    fallbackReason: null,
    warnings: transcript.warnings,
    sourceExact: true,
    contentComplete: !transcript.limited,
    ...(transcript.clipping.length > 0 ? { clipping: transcript.clipping } : {})
  }
}

async function readTerminalOutput(
  args: Parameters<typeof readExactWorkerOutput>[0],
  cursor: ReturnType<typeof decodeWorkerOutputCursor>
): Promise<OrchestrationWorkerReadResult> {
  const processIncarnation = args.runtime.parts.records.getTerminalProcessIncarnation(
    args.terminalHandle
  )
  const paneKey = args.runtime.parts.records.getTerminalPaneKey(args.terminalHandle)
  if (!processIncarnation || !paneKey) {
    throw new OrchestrationError(
      'worker_identity_changed',
      `Worker Dispatch ${args.dispatchId} no longer resolves to its exact process.`
    )
  }
  const sourceIdentity = createWorkerOutputSourceIdentity(['terminal', processIncarnation, paneKey])
  if (
    cursor?.source === 'terminal' &&
    cursor.sourceIdentity !== null &&
    cursor.sourceIdentity !== sourceIdentity
  ) {
    throw sourceChanged()
  }
  const terminal = await args.runtime.parts.queries.readTerminal(args.terminalHandle, {
    cursor: cursor?.source === 'terminal' ? cursor.position : undefined,
    limit: args.limit
  })
  const redactedTerminal = redactWorkerTerminalView(terminal)
  const position =
    terminal.nextCursor !== null && /^\d+$/.test(terminal.nextCursor)
      ? Number.parseInt(terminal.nextCursor, 10)
      : null
  const nextCursor =
    position === null
      ? null
      : encodeWorkerOutputCursor(args.dispatchId, 'terminal', sourceIdentity, position)
  return {
    dispatchId: args.dispatchId,
    source: 'terminal',
    sourceIdentity,
    terminal: {
      ...terminal,
      tail: redactedTerminal.tail,
      ...(redactedTerminal.unfinishedLine
        ? { unfinishedLine: redactedTerminal.unfinishedLine }
        : {}),
      ...(redactedTerminal.draft ? { draft: redactedTerminal.draft } : {})
    },
    cursor: nextCursor,
    status: {
      worker: args.workerState,
      terminal: args.terminalLiveness === 'unverifiable' ? args.terminalStatus : terminal.status,
      ...(args.terminalLiveness ? { liveness: args.terminalLiveness } : {})
    },
    fallbackReason: null,
    warnings: redactedTerminal.warnings,
    sourceExact: true,
    contentComplete: !terminal.truncated,
    ...(terminal.truncated ? { clipping: ['terminal_buffer'] } : {})
  }
}

async function fallbackOrThrow(
  args: Parameters<typeof readExactWorkerOutput>[0],
  reason: OrchestrationWorkerReadFallbackReason,
  warnings: string[] = []
): Promise<OrchestrationWorkerReadResult> {
  if (args.source === 'transcript') {
    throw transcriptRequired(args.dispatchId, reason)
  }
  const fallback = await readTerminalOutput(args, null)
  return fallback.source === 'terminal'
    ? {
        ...fallback,
        fallbackReason: reason,
        sourceExact: false,
        contentComplete: false,
        clipping: [...(fallback.clipping ?? []), 'terminal_fallback'],
        warnings: [...new Set([...fallback.warnings, ...warnings])]
      }
    : fallback
}

function assertCursorSourceMatchesRequest(
  cursorSource: 'terminal' | 'transcript' | undefined,
  requestedSource: OrchestrationWorkerReadSource
): void {
  if (cursorSource && requestedSource !== 'auto' && cursorSource !== requestedSource) {
    throw new OrchestrationError(
      'cursor_invalid',
      `The worker-read cursor is pinned to ${cursorSource} output.`
    )
  }
}

export function orchestrationTimestampToMs(value: string): number {
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value
  const parsed = Date.parse(normalized)
  return Number.isFinite(parsed) ? parsed : 0
}

export function sourceChanged(): OrchestrationError {
  return new OrchestrationError(
    'source_changed',
    'The worker output source changed. Start a fresh worker-read without the old cursor.'
  )
}

function transcriptRequired(
  dispatchId: string,
  reason: OrchestrationWorkerReadFallbackReason
): OrchestrationError {
  return new OrchestrationError(
    'transcript_required',
    `Structured output is unavailable for Dispatch ${dispatchId}: ${reason}. Retry worker-read without --cursor using --source auto or --source terminal. If terminal output is unavailable, check the worker_done report or Task result.`,
    { reason }
  )
}
