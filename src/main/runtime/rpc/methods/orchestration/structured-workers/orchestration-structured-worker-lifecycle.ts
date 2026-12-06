import type { StructuredAgentSessionCloseWork } from '../../../../../native-chat/agent-session-wire/termination/structured-agent-session-close-work'
/** Use live/unverifiable/exited evidence like SSH: loss of host-generation contact never proves death, including a structured host not yet installed. */

import { structuredWorkerIdentityAsleep } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-rest'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { OrchestrationWorkerReadTranscriptResult } from '../../../../../../shared/orchestration/workers/orchestration-worker-output'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { WorkerStructuredJournalArchive } from '../../../../orchestration/workers/archives/structured-worker-journal-archive'
import type { WorkerTerminalReleaseState } from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import {
  readStructuredLineageJournalPage,
  type StructuredLineageJournalPage
} from '../../../../orchestration/workers/archives/structured-worker-journal-page'
import {
  createWorkerOutputSourceIdentity,
  decodeWorkerOutputCursor,
  encodeWorkerOutputCursor
} from '../../../../orchestration/workers/transcripts/worker-output-cursor'
import { pageWorkerTranscriptMessages } from '../../../../orchestration/workers/transcripts/worker-transcript-payload'
import {
  projectStructuredItemToNativeChat,
  projectStructuredItemsToNativeChat
} from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  requireRunningStructuredWorker,
  resolveStructuredWorkerIdentity,
  structuredWorkerAgent,
  structuredWorkerTerminalState
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'

import type { StructuredWorkerObservation } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { StructuredWorkerIdentity } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { releaseStructuredWorkerSession } from './orchestration-structured-worker-session'
import {
  closeStructuredAgentSessionChild,
  type StructuredSessionSurfaceRuntime
} from '../../../../agent-session/lifecycle/structured-agent-session-close'
import {
  chatAssigneeJournal,
  type StructuredJournalSource
} from './orchestration-chat-assignee-journal'

/** The structured worker behind a dispatch, or null when a PTY worker owns it. */
export function resolveStructuredWorkerForDispatch(
  db: OrchestrationDb,
  dispatchId: string
): StructuredWorkerIdentity | null {
  const handle =
    db.getWorkerDispatch(dispatchId)?.agent_terminal_handle ??
    db.getDispatchContextById(dispatchId)?.assignee_handle
  return handle ? resolveStructuredWorkerIdentity(handle, db) : null
}

export type StructuredWorkerStopOutcome = {
  stopped: boolean
  /** Whether a close was actually issued; the receipt's `processAction` may claim nothing more. */
  closeAttempted: boolean
  reason?: string
  /** Its agent was still starting: settles when that start ends (see closeStructuredAgentSessionChild). */
  whenStartEnds?: Promise<boolean>
}

/** Prove stop by observing no host-held session and no live lease after close; void close alone proves nothing.
 * Re-resolve /clear successors after each close. Unverifiable sessions remain untouched and retained. */
export async function stopStructuredWorker(
  identity: StructuredWorkerIdentity,
  runtime?: StructuredSessionSurfaceRuntime &
    Pick<OrcaRuntimeService, 'forgetStructuredSessionMail'>,
  admitClose?: (work: StructuredAgentSessionCloseWork) => boolean
): Promise<StructuredWorkerStopOutcome> {
  const closed = new Set<string>()
  // Any close this stop issued, so a later session's failure cannot erase an earlier close.
  let closeAttempted = false
  // Why a stop settled without a proven exit, such as a start it cancelled.
  let stoppedReason: string | undefined
  for (;;) {
    let sessionId: string
    try {
      sessionId = requireRunningStructuredWorker(identity).sessionId
    } catch (error) {
      // Return uncertainty so worker-stop can settle its already-stopping dispatch instead of stranding it.
      const reason = error instanceof Error ? error.message : String(error)
      return { stopped: false, closeAttempted, reason }
    }
    if (closed.has(sessionId)) {
      return { stopped: true, closeAttempted, ...(stoppedReason ? { reason: stoppedReason } : {}) }
    }
    closed.add(sessionId)
    const outcome = await closeStructuredAgentSessionChild(sessionId, {
      ...(runtime ? { runtime } : {}),
      ...(admitClose ? { admitClose } : {}),
      // Release redrive after close but before proof; an unsettled close returns early, leaving an unowned subscription otherwise.
      afterClose: () => releaseStructuredWorkerSession(identity.sessionId, runtime)
    })
    closeAttempted ||= outcome.closeAttempted
    if (!outcome.stopped) {
      return { ...outcome, closeAttempted }
    }
    stoppedReason ??= outcome.reason
  }
}

/** The structured half of `worker-read`, or null when a PTY worker owns the dispatch. */
export async function readStructuredWorkerOutput(args: {
  db: OrchestrationDb
  dispatchId: string
  workerState: string
  /** What the caller's observation actually proved; never inferred from being able to read. */
  liveness: StructuredWorkerObservation['status']
  source?: 'auto' | 'transcript' | 'terminal'
  cursor?: string | number
  limit?: number
}): Promise<OrchestrationWorkerReadTranscriptResult | null> {
  const identity = resolveStructuredWorkerForDispatch(args.db, args.dispatchId)
  const journal = identity
    ? { source: identity, agent: structuredWorkerAgent(identity) }
    : chatAssigneeJournal(args.db, args.dispatchId)
  if (!journal) {
    return null
  }
  if (args.source === 'terminal') {
    throw new OrchestrationError(
      'archive_unavailable',
      // Keep refusals mode-neutral; auto/transcript work for every worker.
      `Worker Dispatch ${args.dispatchId} has no terminal output; read it with --source auto or --source transcript.`
    )
  }
  const read = await readStructuredWorkerJournal({
    identity: journal.source,
    dispatchId: args.dispatchId,
    workerState: args.workerState,
    liveness: args.liveness,
    agent: journal.agent,
    ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
    ...(args.limit === undefined ? {} : { limit: args.limit })
  })
  // The process verdicts stay as observed; a held worker Orca put to sleep says so beside them.
  return identity && args.liveness === 'exited' && structuredWorkerIdentityAsleep(identity, args.db)
    ? { ...read, status: { ...read.status, agentAsleep: true } }
    : read
}

/** Journal page in the shape `worker-read --source transcript` already serves. */
export async function readStructuredWorkerJournal(args: {
  identity: StructuredJournalSource
  dispatchId: string
  workerState: string
  liveness: StructuredWorkerObservation['status']
  agent: AgentType
  /** A released worker's history, read from its closed session. */
  archived?: boolean
  cursor?: string | number
  limit?: number
}): Promise<OrchestrationWorkerReadTranscriptResult> {
  const running = requireRunningStructuredWorker(args.identity)
  const page = await readStructuredLineageJournalPage(running.lineage)
  if (!page) {
    throw new OrchestrationError(
      'transcript_required',
      `The transcript for Dispatch ${args.dispatchId} could not be read; its session is not attached.`
    )
  }
  const cursor = decodeWorkerOutputCursor(args.cursor, args.dispatchId)
  if (cursor && cursor.source !== 'transcript') {
    throw new OrchestrationError(
      'source_changed',
      'The worker output source changed. Start a fresh worker-read without the old cursor.'
    )
  }
  const messages = projectStructuredItemsToNativeChat(page.items)
  // Identity of the PREFIX the caller already holds — see `structuredJournalPrefixIdentity`.
  const identityAt = (position: number): string =>
    structuredJournalPrefixIdentity({ identity: args.identity, page, position })
  if (cursor) {
    // An initial read of an empty journal stamps `''` as its oldest item; accept it at p=0 before the window slides.
    const matchesEmptyStart =
      cursor.position === 0 &&
      !page.hasOlder &&
      cursor.sourceIdentity ===
        createWorkerOutputSourceIdentity([
          'structured-journal',
          args.identity.processIncarnation,
          args.identity.paneKey,
          ''
        ])
    if (
      cursor.position > messages.length ||
      (!matchesEmptyStart && cursor.sourceIdentity !== identityAt(cursor.position))
    ) {
      throw new OrchestrationError(
        'source_changed',
        'The worker output source changed. Start a fresh worker-read without the old cursor.'
      )
    }
  }
  return pageMessages({
    messages,
    alreadyBounded: false,
    warnings: page.hasOlder ? ['Older journal items were omitted from this page.'] : [],
    limited: page.hasOlder,
    dispatchId: args.dispatchId,
    workerState: args.workerState,
    agent: args.agent,
    identityAt,
    start: cursor?.position,
    limit: args.limit,
    archived: args.archived ?? false,
    liveness: args.liveness
  })
}

/** Anchor cursors to the oldest item and the ids/revisions of messages below position.
 * Journal messages mutate or appear in place, so oldest-item-only misses omissions/duplicates.
 * Hash only the consumed prefix: unseen tail growth must not invalidate active readers; oldest-item changes still detect window slides. */
function structuredJournalPrefixIdentity(args: {
  identity: StructuredJournalSource
  page: StructuredLineageJournalPage
  position: number
}): string {
  // Namespace successor items by session because /clear copies drafts; keep root ids bare for earlier cursors.
  const itemKey = (index: number): string => {
    const itemId = args.page.items[index]?.itemId ?? ''
    const sessionId = args.page.sessionIds[index]
    return sessionId === undefined || sessionId === args.identity.sessionId
      ? itemId
      : `${sessionId}/${itemId}`
  }
  // Fingerprint message-producing items in projection order; bounded output is their prefix.
  const projected = args.page.items.flatMap((item, index) =>
    projectStructuredItemToNativeChat(item) === null ? [] : [{ index, revision: item.revision }]
  )
  return createWorkerOutputSourceIdentity([
    'structured-journal',
    args.identity.processIncarnation,
    args.identity.paneKey,
    args.page.items.length > 0 ? itemKey(0) : '',
    ...projected
      .slice(0, args.position)
      .flatMap(({ index, revision }) => [itemKey(index), String(revision)])
  ])
}

export function readArchivedStructuredJournal(args: {
  dispatchId: string
  workerState: string
  resourceId: string
  createdAt: string
  /** Only a SETTLED release proves the session is gone; `releasing` and `unknown` never do. */
  releaseState: WorkerTerminalReleaseState
  archive: WorkerStructuredJournalArchive
  cursor?: string | number
  limit?: number
}): OrchestrationWorkerReadTranscriptResult {
  const sourceIdentity = createWorkerOutputSourceIdentity([
    'released-structured-journal',
    args.resourceId,
    args.archive.processIncarnation,
    args.createdAt
  ])
  const cursor = decodeWorkerOutputCursor(args.cursor, args.dispatchId)
  if (
    cursor &&
    (cursor.source !== 'transcript' ||
      cursor.position > args.archive.messages.length ||
      cursor.sourceIdentity !== sourceIdentity)
  ) {
    throw new OrchestrationError(
      'source_changed',
      'The worker output source changed. Start a fresh worker-read without the old cursor.'
    )
  }
  return pageMessages({
    messages: args.archive.messages,
    alreadyBounded: true,
    warnings: args.archive.warnings,
    limited: args.archive.limited,
    dispatchId: args.dispatchId,
    workerState: args.workerState,
    agent: args.archive.agent,
    // Frozen archives cannot revise under a cursor, so their identity is constant.
    identityAt: () => sourceIdentity,
    start: cursor?.position,
    limit: args.limit,
    archived: true,
    // Archives precede close and prove no exit; only settled release can certify death (docs/reference/ssh-execution-boundary.md).
    liveness: args.releaseState === 'released' ? 'exited' : 'unverifiable'
  })
}

function pageMessages(input: {
  messages: readonly NativeChatMessage[]
  alreadyBounded: boolean
  /** Source-level omissions, independent of this page. */
  warnings: string[]
  limited: boolean
  dispatchId: string
  workerState: string
  agent: AgentType
  /** Identity of the prefix below a position; the returned cursor is stamped with its own end. */
  identityAt: (position: number) => string
  start: number | undefined
  limit: number | undefined
  archived: boolean
  liveness: StructuredWorkerObservation['status']
}): OrchestrationWorkerReadTranscriptResult {
  const page = pageWorkerTranscriptMessages(input)
  const end = page.end
  // Stamp the prefix through end so later revisions below it invalidate the next cursor.
  const sourceIdentity = input.identityAt(end)
  const nextCursor = encodeWorkerOutputCursor(input.dispatchId, 'transcript', sourceIdentity, end)
  return {
    dispatchId: input.dispatchId,
    source: 'transcript',
    sourceIdentity,
    provider: input.agent,
    transcript: {
      messages: page.messages,
      nextCursor,
      limited: input.limited || page.limited,
      returnedMessageCount: page.messages.length
    },
    cursor: nextCursor,
    status: {
      worker: input.workerState,
      terminal: structuredWorkerTerminalState(input.liveness),
      liveness: input.liveness
    },
    fallbackReason: null,
    warnings: [...page.warnings, ...input.warnings],
    ...(input.archived ? { archived: true } : {})
  }
}
