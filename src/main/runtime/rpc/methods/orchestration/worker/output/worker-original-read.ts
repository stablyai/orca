import { liveCodexRolloutPath } from '../../../../../../codex/history/resume/codex-rollout-layout'
import { wslHookRelayConnectionId } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type {
  OrchestrationWorkerReadResult,
  OrchestrationWorkerReadSource
} from '../../../../../../../shared/orchestration/workers/orchestration-worker-output'
import type { PtyLivenessVerdict } from '../../../../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../../../../../shared/orchestration/orchestration-session-caller-codes'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type {
  WorkerTerminalArchiveKind,
  WorkerTerminalResourceRow
} from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { structuredWorkerAgent } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { StructuredWorkerIdentity } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import type { WorkerOutputReference } from '../../../../../orchestration/workers/archives/worker-output-archive'
import {
  createWorkerOutputSourceIdentity,
  decodeWorkerOutputCursor
} from '../../../../../orchestration/workers/transcripts/worker-output-cursor'
import {
  readStructuredWorkerJournal,
  resolveStructuredWorkerForDispatch
} from '../../structured-workers/orchestration-structured-worker-lifecycle'
import {
  liveWorkerTranscriptIdentity,
  sourceChanged,
  workerTranscriptReadResult
} from './worker-output'

export type ReleasedWorkerReadArgs = {
  db: OrchestrationDb
  dispatchId: string
  workerState: string
  resource: Pick<WorkerTerminalResourceRow, 'id' | 'terminal_handle' | 'release_state'>
  source?: OrchestrationWorkerReadSource
  cursor?: string | number
  limit?: number
  /** Process evidence is separate from the fact that the worker was released. */
  liveness?: PtyLivenessVerdict['status']
  prefetchedStructuredIdentity?: StructuredWorkerIdentity | null
}

/** Output a reference points at, whether a release row stored it or saved state derived it. */
export async function readWorkerOutputFromReference(
  args: ReleasedWorkerReadArgs,
  kind: WorkerTerminalArchiveKind,
  reference: WorkerOutputReference
): Promise<OrchestrationWorkerReadResult> {
  if (kind === 'terminal_tail') {
    throw outputUnavailable(
      args.dispatchId,
      `it had no transcript to read (${reference.fallbackReason ?? 'session_not_reported'})`
    )
  }
  if (args.source === 'terminal') {
    throw new OrchestrationError(
      'archive_unavailable',
      `Dispatch ${args.dispatchId} keeps its transcript only; terminal output was released.`
    )
  }
  return kind === 'structured_journal'
    ? readReleasedChatHistory(args, reference)
    : readReleasedTranscript(args, reference)
}

async function readReleasedTranscript(
  args: ReleasedWorkerReadArgs,
  reference: WorkerOutputReference
): Promise<OrchestrationWorkerReadResult> {
  const { agent, sessionId, transcriptPath, wslDistro } = reference
  if (!agent || !sessionId) {
    throw outputUnavailable(args.dispatchId, 'its transcript was never located')
  }
  const cursor = decodeWorkerOutputCursor(args.cursor, args.dispatchId)
  if (cursor && (cursor.source !== 'transcript' || !cursor.boundaryCheckpoint)) {
    throw sourceChanged()
  }
  const { readWorkerTranscript } =
    await import('../../../../../orchestration/workers/transcripts/worker-transcript-read')
  const transcript = await readWorkerTranscript({
    agent,
    sessionId,
    transcriptPath,
    wslDistro,
    offset: cursor?.position,
    expectedBoundaryCheckpoint: cursor?.boundaryCheckpoint ?? undefined,
    limit: args.limit
  })
  if (!transcript.ok) {
    if (transcript.reason === 'source_changed') {
      throw sourceChanged()
    }
    throw outputUnavailable(args.dispatchId, `its transcript is gone (${transcript.reason})`)
  }
  const sourceIdentity = createWorkerOutputSourceIdentity([
    'released-transcript',
    args.resource.id,
    reference.processIncarnation ?? '',
    agent,
    sessionId,
    liveCodexRolloutPath(transcript.filePath),
    transcript.sourceFingerprint
  ])
  if (cursor && cursor.sourceIdentity !== sourceIdentity) {
    // Release still reads the original bytes. Accept a live cursor only with the full live identity.
    const { processIncarnation, providerSessionKey } = reference
    if (!processIncarnation || !providerSessionKey) {
      throw sourceChanged()
    }
    const liveIdentity = liveWorkerTranscriptIdentity(
      {
        agent,
        processIncarnation,
        providerSession: { key: providerSessionKey, id: sessionId },
        connectionId: wslDistro ? wslHookRelayConnectionId(wslDistro) : null
      },
      transcript
    )
    if (cursor.sourceIdentity !== liveIdentity) {
      throw sourceChanged()
    }
  }
  return {
    ...workerTranscriptReadResult({
      dispatchId: args.dispatchId,
      sourceIdentity,
      agent,
      transcript,
      status: releasedStatus(args)
    }),
    archived: true
  }
}

async function readReleasedChatHistory(
  args: ReleasedWorkerReadArgs,
  reference: WorkerOutputReference
): Promise<OrchestrationWorkerReadResult> {
  const identity =
    args.prefetchedStructuredIdentity !== undefined
      ? args.prefetchedStructuredIdentity
      : resolveStructuredWorkerForDispatch(args.db, args.dispatchId)
  if (!identity) {
    throw outputUnavailable(args.dispatchId, 'its chat is no longer recorded')
  }
  const status = releasedStatus(args)
  try {
    return await readStructuredWorkerJournal({
      identity,
      dispatchId: args.dispatchId,
      workerState: args.workerState,
      liveness: status.liveness,
      agent: reference.agent ?? structuredWorkerAgent(identity),
      archived: true,
      ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
      ...(args.limit === undefined ? {} : { limit: args.limit })
    })
  } catch (error) {
    // Cursor, host-boundary and other refusals keep their own codes, as on a live read.
    if (
      error instanceof OrchestrationError &&
      (error.code === 'transcript_required' || error.code === CODES.notLive)
    ) {
      throw outputUnavailable(args.dispatchId, 'its chat history could not be read')
    }
    throw error
  }
}

function releasedStatus(args: ReleasedWorkerReadArgs): {
  worker: string
  terminal: 'running' | 'exited' | 'unknown'
  liveness: PtyLivenessVerdict['status']
} {
  // Only a settled host-confirmed release proves exit.
  const liveness =
    args.liveness ?? (args.resource.release_state === 'released' ? 'exited' : 'unverifiable')
  return {
    worker: args.workerState,
    terminal: liveness === 'live' ? 'running' : liveness === 'exited' ? 'exited' : 'unknown',
    liveness
  }
}

function outputUnavailable(dispatchId: string, why: string): OrchestrationError {
  return new OrchestrationError(
    'archive_unavailable',
    `The output of Dispatch ${dispatchId} is no longer available: ${why}. See its report (worker_done) or task result.`
  )
}
