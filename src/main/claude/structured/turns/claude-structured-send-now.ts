import { randomUUID } from 'node:crypto'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { claudeNextJoinsCompactedRequest } from '../../cli-capabilities/claude-hook-event-versions'
import { claudeLeftUnanswered } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { dispatchWriteOutcomeUnknownReason } from '../../../native-chat/agent-session-journal/projection/journal-dispatch-doubt-reasons'
import {
  createStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { claudeUserMessageWasProvablyUnwritten } from '../../sdk-transport/claude-agent-sdk-user-message-queue'
import type { ClaudeDispatchWaiter } from '../claude-structured-dispatch-state'
import type {
  ClaudeSession,
  ClaudeStructuredSessionAdapterDeps
} from '../claude-structured-session-state'
import {
  rejectClaudeDispatchWaiters,
  releaseClaudeDispatchWaitersInDoubt
} from '../dispatch/claude-structured-dispatch'
import { backgroundClaudeWorkForSteer } from '../launch/claude-steer-background'
import type { ClaudeLateDispatchSettlement } from './claude-replay-turn-resolution'

// How long the CLI gets to take the message in at the step boundary backgrounding opens.
const CLAUDE_SEND_NOW_TAKE_IN_MS = 1_000
/** Without it, Orca cannot tell what became of a withdrawn message. */
const LIFECYCLE_CAPABILITY = 'msg_lifecycle_v1'

function waitingClaudeWaiters(session: ClaudeSession): ClaudeDispatchWaiter[] {
  // A `now` write would abort and restart a compaction, so nothing is offered during one.
  if (!session.capabilities.includes(LIFECYCLE_CAPABILITY) || session.compacting) {
    return []
  }
  return session.dispatchWaiters.filter((waiter) => waiter.held && !waiter.sendingNow)
}

export function claudeWaitingSends(session: ClaudeSession | undefined): ReadonlySet<string> {
  return new Set(
    session ? waitingClaudeWaiters(session).flatMap((waiter) => waiter.clientMessageId ?? []) : []
  )
}

/**
 * Delivers a message the CLI holds for its running step. Running commands and subagents move to
 * the background, which lets the CLI take it in itself. Otherwise the message is withdrawn and
 * written again as `now`; the CLI refuses the withdrawal once it has read it, so it is never sent
 * twice. The CLI's own `interrupt {send_now}` aborted the turn and killed that work instead.
 */
export async function sendClaudeMessageNow(
  session: ClaudeSession,
  input: { sessionId: string; clientMessageId: string },
  logger: StructuredAgentSessionLogger,
  onSettledLate?: ClaudeLateDispatchSettlement
): Promise<boolean> {
  const waiter = waitingClaudeWaiters(session).find(
    (candidate) => candidate.clientMessageId === input.clientMessageId
  )
  const held = waiter?.held
  if (!waiter || !held) {
    return false
  }
  waiter.sendingNow = 'started'
  try {
    const moved = await backgroundClaudeWorkForSteer(session, input, logger)
    if (moved > 0 && (await takenIn(session, waiter, CLAUDE_SEND_NOW_TAKE_IN_MS))) {
      return true
    }
    if (!session.dispatchWaiters.includes(waiter)) {
      return true
    }
    // A compaction that began meanwhile keeps the message queued: a `now` write would restart it.
    if (session.compacting) {
      return false
    }
    waiter.sendingNow = 'withdrawing'
    let withdrawn: boolean
    try {
      withdrawn = await session.connection.cancelAsyncMessage(waiter.sentUuid)
    } catch (error) {
      // Its echo arrived while the withdrawal was pending.
      if (waiter.settledUuid) {
        return true
      }
      // Unanswered, the CLI may still drop it and its frame for that is ignored above.
      if (claudeLeftUnanswered(error)) {
        const reason = dispatchWriteOutcomeUnknownReason(error)
        releaseClaudeDispatchWaitersInDoubt(session, [waiter], reason, onSettledLate)
      }
      return false
    }
    if (!withdrawn) {
      return true
    }
    // The CLI drops a second write under a uuid it has seen.
    waiter.sentUuid = randomUUID()
    delete waiter.commandLifecycle
    waiter.sendingNow = 'started'
    try {
      const priority =
        session.compacting && claudeNextJoinsCompactedRequest(session.translator?.cliVersion)
          ? 'next'
          : 'now'
      await session.connection.send({ ...held, uuid: waiter.sentUuid, priority })
    } catch (error) {
      // Its echo arrived before the write settled.
      if (waiter.settledUuid) {
        return true
      }
      // Withdrawn and not re-written: say so, unless the write may have reached the CLI.
      if (claudeUserMessageWasProvablyUnwritten(error)) {
        const unwritten = agentSessionFailureFact('writeFailed')
        rejectClaudeDispatchWaiters(session, [waiter.sentUuid], unwritten, onSettledLate)
      } else {
        const reason = dispatchWriteOutcomeUnknownReason(error)
        releaseClaudeDispatchWaitersInDoubt(session, [waiter], reason, onSettledLate)
      }
      return false
    }
    delete waiter.held
    return true
  } finally {
    delete waiter.sendingNow
  }
}

/** True once the echo (or any verdict) has settled the send. */
async function takenIn(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter,
  timeoutMs: number
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    new Promise<void>((resolve) => {
      const settle = waiter.resolve
      waiter.resolve = (uuid) => {
        settle(uuid)
        resolve()
      }
    }),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
  ])
  clearTimeout(timer)
  return !session.dispatchWaiters.includes(waiter)
}

export function claudeDeliverNowOf(
  sessions: ReadonlyMap<string, ClaudeSession>,
  deps: () => ClaudeStructuredSessionAdapterDeps
): NonNullable<StructuredAgentSessionAdapter['deliverNow']> {
  return {
    waiting: (sessionId) => claudeWaitingSends(sessions.get(sessionId)),
    send: async (input) => {
      const session = sessions.get(input.sessionId)
      const { logger = createStructuredAgentSessionLogger(), onDispatchSettledLate } = deps()
      return session
        ? sendClaudeMessageNow(session, input, logger, (settled) =>
            onDispatchSettledLate?.({ sessionId: input.sessionId, ...settled })
          )
        : false
    }
  }
}
