// Continue interrupted work only after opt-in; verify prior actions and attribute the instruction to Orca.

import {
  AGENT_SESSION_RESTART_CONTINUATION_NOTE,
  moveContinuationNote
} from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { beforeStructuredAgentSessionDispatch } from '../delivery/structured-agent-session-before-dispatch'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionRefusalReference,
  type AgentSessionRefusalReference,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  noteContinuationOutcome,
  refusedBy,
  reportNoteFailed,
  RESTART_CONTINUATION_UNANSWERED,
  restartNoteWriter,
  settledVerdict,
  settleUnansweredSafely,
  verdictOf,
  type ContinuationSubmission
} from './structured-agent-session-continuation-verdict'
import {
  agentSessionSendSubmission,
  type AgentSessionMutationEnvelope
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import {
  continuationEnvelopeOf,
  type MoveDestination
} from './structured-agent-session-restart-continuation-envelope'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { liftStructuredQueueRestartHold } from '../delivery/structured-agent-session-queued-pause'

import type {
  ContinuationOptions,
  StructuredAgentSessionRestartResumeSurfaces
} from './structured-agent-session-restart-resume-wiring'

export { RESTART_CONTINUATION_UNANSWERED }

/** Envelope acceptance proves only host ownership; preserve provider pending/unknown/rejected outcomes. */
export type StructuredAgentSessionContinuationOutcome = {
  sessionId: string
  outcome: 'continued' | 'pending' | 'unknown' | 'refused'
  transientStart?: true
  reason?: string
  /** Startup refusal; reason then carries its code. */
  refusal?: AgentSessionRefusalReference
}

export type StructuredAgentSessionContinuationHost = Pick<
  StructuredAgentSessionRestartResumeSurfaces,
  'awaitSendSettlement' | 'awaitSendHandedOver' | 'awaitSendDispatched'
> & {
  sessions: ReadonlyMap<string, { journal: AgentSessionJournal }>
  /** Record fence, even for closed conversations; null means no record. */
  conversationFence: (sessionId: string) => number | null
  send: StructuredAgentSessionRestartResumeSurfaces['send']
  logger: StructuredAgentSessionLogger
  now: () => number
  /** Recheck under acceptance serialization so the first post-restart message wins. */
  stillResumable: (marker: AgentSessionResumeMarker) => Promise<boolean>
}

/** Bind serialized acceptance checks, settlement waits and attribution notes to the host. */
export function continuationDeps(
  host: Omit<StructuredAgentSessionContinuationHost, 'stillResumable'>,
  stillWanted: () => Promise<boolean>,
  options?: ContinuationOptions
): StructuredAgentSessionContinuationDeps {
  return {
    deferRefusedNote: options?.deferRefusedNote,
    currentFence: host.conversationFence,
    send: (input) =>
      host.send({
        ...input,
        continuation: true,
        ...options?.move,
        ...(options?.restartAccount ? { restartAccount: options.restartAccount } : {}),
        beforeRun: async () => {
          if (!(await stillWanted())) {
            throw new RestartContinuationSupersededError()
          }
        }
      }),
    awaitSettlement: async (sessionId, clientMessageId, signal, budgetMs) =>
      agentSessionSendSubmission(
        (await host.awaitSendSettlement(sessionId, clientMessageId, signal, budgetMs))?.value
      ),
    awaitHandedOver: async (sessionId, clientMessageId) =>
      agentSessionSendSubmission(
        (await host.awaitSendHandedOver(sessionId, clientMessageId))?.value
      ),
    awaitDispatched: async (sessionId, clientMessageId, signal, budgetMs) =>
      agentSessionSendSubmission(
        (await host.awaitSendDispatched(sessionId, clientMessageId, signal, budgetMs))?.value
      ),
    settleUnanswered: async (sessionId, clientMessageId) => {
      const settle = async (): Promise<ContinuationSubmission | undefined> => {
        const session = host.sessions.get(sessionId)
        const fence = host.conversationFence(sessionId)
        if (!session || fence === null) {
          return undefined
        }
        const submission = await session.journal.reads.submission(clientMessageId)
        if (submission?.dispatchState === 'accepted' || submission?.dispatchState === 'rejected') {
          return submission
        }
        if (submission?.dispatchState !== 'pending' || submission.handedOverAt === undefined) {
          return undefined
        }
        await session.journal.resolveDispatch({
          clientMessageId,
          state: 'unknown',
          reason: RESTART_CONTINUATION_UNANSWERED,
          fence
        })
        return session.journal.reads.submission(clientMessageId)
      }
      return options?.boundSettlement ? options.boundSettlement(settle) : settle()
    },
    ...(options?.answerWaitMs === undefined ? {} : { answerWaitMs: options.answerWaitMs }),
    logger: host.logger,
    note: restartNoteWriter(host),
    liftRestartHold: async (sessionId) => {
      const session = host.sessions.get(sessionId)
      const fence = host.conversationFence(sessionId)
      if (session && fence !== null) {
        await liftStructuredQueueRestartHold(session.journal, fence)
      }
    }
  }
}

export const RESTART_CONTINUATION_SUPERSEDED = 'agent_session_restart_work_superseded'

/** Pre-dispatch proof that supersession delivered nothing. */
export class RestartContinuationSupersededError extends AgentSessionPreDispatchError {
  constructor() {
    super(RESTART_CONTINUATION_SUPERSEDED)
    this.name = 'RestartContinuationSupersededError'
  }
}

export type StructuredAgentSessionContinuationDeps = {
  deferRefusedNote?: () => boolean
  currentFence: (sessionId: string) => number | null
  send: (input: {
    envelope: AgentSessionMutationEnvelope
    body: AgentJournalMessageItem
  }) => Promise<{
    ok: boolean
    refusal?: AgentSessionWireRefusal
    /** Provider verdict is in submission; queued exists only for host return-type compatibility. */
    value?: { submission?: { dispatchState?: string; reason?: string | null }; queued?: unknown }
  }>
  /** Send acceptance may still be pending; await delivery verdict, with undefined proving nothing. */
  awaitSettlement: (
    sessionId: string,
    clientMessageId: string,
    signal?: AbortSignal,
    budgetMs?: number
  ) => Promise<ContinuationSubmission | undefined>
  /** Wait for handover/rejection; undefined means the wait ended without proof. */
  awaitHandedOver: (
    sessionId: string,
    clientMessageId: string
  ) => Promise<ContinuationSubmission | undefined>
  /** Provider's own answer, past a turn that ended without taking the send; undefined proves nothing. */
  awaitDispatched: (
    sessionId: string,
    clientMessageId: string,
    signal?: AbortSignal,
    budgetMs?: number
  ) => Promise<ContinuationSubmission | undefined>
  /** Per-chat post-handover verdict budget; bounds waits even while sibling chats are still handing over. */
  answerWaitMs?: number
  /** Move a still-pending handed-over continuation to unknown; return an already-terminal submission if observed. */
  settleUnanswered: (
    sessionId: string,
    clientMessageId: string
  ) => Promise<ContinuationSubmission | undefined>
  /** Attribute host continuation/failure; older clients render tone as plain text. */
  note: (
    sessionId: string,
    text: string,
    tone?: 'error' | 'warning',
    continuationId?: string
  ) => Promise<void>
  /** Release cards held only by the restart once the person's continuation is accepted. */
  liftRestartHold: (sessionId: string) => Promise<void>
  /** Required to report best-effort note failures. */
  logger: StructuredAgentSessionLogger
  /** Answer at acceptance; caller reports pre-acceptance refusal without duplicate retry notes. */
  answerAtAcceptance?: true
}

export type StartedStructuredAgentSessionContinuation =
  | { done: StructuredAgentSessionContinuationOutcome }
  | {
      verdict: (
        signal?: AbortSignal
      ) => Promise<StructuredAgentSessionContinuationOutcome | undefined>
      settleUnanswered: () => Promise<StructuredAgentSessionContinuationOutcome>
    }

type PendingStructuredAgentSessionContinuation =
  | { done: StructuredAgentSessionContinuationOutcome }
  | {
      clientMessageId: string
      verdict: (signal?: AbortSignal) => Promise<StructuredAgentSessionContinuationOutcome>
    }

/** Return at handover/start failure, or optional acceptance; await provider verdict separately from batch slots. */
export async function startStructuredAgentSessionContinuation(
  host: StructuredAgentSessionContinuationDeps,
  sessionId: string,
  marker: Pick<AgentSessionResumeMarker, 'activity'> & {
    accountMove?: true
    chatMove?: MoveDestination
  },
  continuationId: string
): Promise<StartedStructuredAgentSessionContinuation> {
  const worded: typeof host = marker.chatMove
    ? {
        ...host,
        note: (id, text, tone, rowId) => host.note(id, moveContinuationNote(text), tone, rowId)
      }
    : host
  // An account move's note states a result, so it waits for one.
  const asking = marker.accountMove ? undefined : noteAsked(worded, sessionId, continuationId)
  const deps = asking?.deps ?? worded
  let started: PendingStructuredAgentSessionContinuation
  try {
    started = await sendContinuation(deps, sessionId, marker, continuationId)
  } catch (error) {
    asking?.drop()
    // Supersession is not failure and needs no chat note.
    if (!(error instanceof RestartContinuationSupersededError) && !deps.answerAtAcceptance) {
      await noteContinuationOutcome(deps, sessionId, { sessionId, outcome: 'refused' })
    }
    throw error
  }
  if ('done' in started) {
    asking?.drop()
    if (!(deps.answerAtAcceptance && started.done.outcome === 'refused')) {
      await noteContinuationOutcome(deps, sessionId, started.done)
    }
    return started
  }
  const { clientMessageId, verdict } = started
  let claimed = false
  const finish = async (
    outcome: StructuredAgentSessionContinuationOutcome
  ): Promise<StructuredAgentSessionContinuationOutcome> => {
    let resolved = outcome
    if (outcome.outcome === 'unknown' || outcome.outcome === 'pending') {
      const terminal = await settleUnansweredSafely(deps, sessionId, clientMessageId)
      if (terminal) {
        resolved = verdictOf(sessionId, terminal)
      }
    }
    await noteContinuationOutcome(deps, sessionId, resolved)
    return resolved
  }
  return {
    verdict: async (signal) => {
      const outcome = await verdict(signal)
      if (
        claimed ||
        (signal?.aborted && outcome.outcome !== 'continued' && outcome.outcome !== 'refused')
      ) {
        return undefined
      }
      claimed = true
      return finish(outcome)
    },
    settleUnanswered: async () => {
      if (claimed) {
        return { sessionId, outcome: 'unknown' }
      }
      claimed = true
      return finish({ sessionId, outcome: 'unknown' })
    }
  }
}

/** One row per continuation. It is saved before the agent gets the message, so it stands above the
 *  turn; a continuation that then fails rewrites it. */
function noteAsked(
  host: StructuredAgentSessionContinuationDeps,
  sessionId: string,
  continuationId: string
) {
  let asked = false
  const drop = beforeStructuredAgentSessionDispatch(continuationId, async () => {
    try {
      await host.note(sessionId, AGENT_SESSION_RESTART_CONTINUATION_NOTE, undefined, continuationId)
      asked = true
    } catch {
      reportNoteFailed(host, sessionId)
    }
  })
  const deps: StructuredAgentSessionContinuationDeps = {
    ...host,
    note: async (id, text, tone) => {
      if (!asked || text !== AGENT_SESSION_RESTART_CONTINUATION_NOTE) {
        await host.note(id, text, tone, continuationId)
      }
    }
  }
  return { deps, drop }
}

async function sendContinuation(
  deps: StructuredAgentSessionContinuationDeps,
  sessionId: string,
  marker: Pick<AgentSessionResumeMarker, 'activity'>,
  continuationId: string
): Promise<PendingStructuredAgentSessionContinuation> {
  const fence = deps.currentFence(sessionId)
  if (fence === null) {
    return { done: { sessionId, outcome: 'refused', reason: 'agent_session_not_attached' } }
  }
  const { envelope, body } = await continuationEnvelopeOf(sessionId, fence, marker, continuationId)
  const sent = await deps.send({ envelope, body }).catch((error: unknown) => {
    if (error instanceof AgentSessionPreDispatchError) {
      throw error
    }
    // Persistence can fail after dispatch; a thrown send is not proof of non-delivery.
    deps.logger.warn('sending a restart continuation failed', {
      scope: 'restart-continuation-send',
      sessionId
    })
    return null
  })
  if (!sent) {
    return { done: { sessionId, outcome: 'unknown' } }
  }
  if (!sent.ok) {
    return {
      done: {
        sessionId,
        outcome: 'refused',
        reason: sent.refusal?.code ?? 'agent_session_send_failed',
        ...(sent.refusal ? { refusal: agentSessionRefusalReference(sent.refusal) } : {})
      }
    }
  }
  const clientMessageId = envelope.clientOperationId
  const handOver = () => deps.awaitHandedOver(sessionId, clientMessageId).catch(() => undefined)
  const settle = (handedOver: ContinuationSubmission | undefined, signal?: AbortSignal) =>
    settledVerdict(
      deps,
      sessionId,
      clientMessageId,
      handedOver ?? sent.value?.submission,
      signal,
      deps.answerWaitMs
    )
  if (deps.answerAtAcceptance) {
    // Startup may outlast the client’s wait; verdict notes report later refusal.
    return { clientMessageId, verdict: async (signal) => settle(await handOver(), signal) }
  }
  const handedOver = await handOver()
  if (handedOver?.dispatchState === 'rejected') {
    return { done: refusedBy(sessionId, handedOver) }
  }
  return { clientMessageId, verdict: (signal) => settle(handedOver, signal) }
}
