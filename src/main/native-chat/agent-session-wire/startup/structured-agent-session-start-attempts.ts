import {
  beginInstructionRecoveryDeadline,
  BotInstructionRecoveryDeadline,
  instructionRecoveryOutcomeUnknown,
  settleInstructionRecoveryFailure
} from './structured-agent-session-instruction-recovery'
import { structuredAgentSessionHandingOver } from '../delivery/structured-agent-session-handing-over'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { refuseUnclassified } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionWriteNoticeEnglish } from '../../../../shared/agent-session/failures/agent-session-refusal-notice'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionAttachLock } from '../acquisition/structured-agent-session-attach-lock'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-agent-start'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChildIdentity
} from '../host/structured-agent-session-host-types'
import {
  structuredAgentSessionStartFlightLock,
  type StructuredAgentSessionStartFlightChild
} from './structured-agent-session-start-flight'
import { structuredAgentSessionStartReplay } from './structured-agent-session-start-replay'
import {
  isStructuredAgentSessionStartupContractBreach,
  isStructuredAgentSessionStartupExpired
} from './structured-agent-session-startup-attempt-contract'
import type { AgentSessionStartFailure } from './structured-agent-session-start-failure'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { refusedStructuredAgentSessionStart } from './structured-agent-session-start-eligibility'
import {
  refusedStructuredAgentSessionStart as failedStart,
  recordStructuredAgentSessionStartFailure
} from './structured-agent-session-start-failure-row'
import { structuredAgentSessionStartFailure } from './structured-agent-session-failure-text'
import { structuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import { providerChildExitProven } from '../host/structured-agent-session-provider-child'
import { fallBackFromRefusedAuto } from './structured-agent-session-refused-auto-fallback'
import { hasUnsettledStart } from '../delivery/structured-agent-session-input-selection'

export function registerStructuredAgentSessionStart(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  startedFor: string | undefined,
  run: (
    lock: StructuredAgentSessionAttachLock,
    attemptId: string,
    accountFence?: AgentSessionAccountHome
  ) => Promise<StructuredAgentSessionResumeOutcome>
): Promise<StructuredAgentSessionResumeOutcome> {
  const { startFlights: flights, startupAttempts: attempts, acquireAborts } = context.runtimeState
  const acquire = acquireAborts.begin(sessionId)
  let attemptId = randomUUID()
  let handle = attempts.begin(sessionId, attemptId)
  const registeredAt = handle.registeredAt
  const endRecoveryDeadline = beginInstructionRecoveryDeadline(context, sessionId, acquire.abort)
  const children: StructuredAgentSessionStartFlightChild[] = []
  const replay = structuredAgentSessionStartReplay(context, sessionId, startedFor, {
    signal: acquire.signal,
    pastCeiling: () => attempts.pastCeiling(registeredAt),
    remainingMs: () => attempts.remainingMs(registeredAt)
  })
  const register = () =>
    flights.register(sessionId, {
      attemptId,
      outcome,
      abort: acquire.abort,
      signal: acquire.signal,
      children
    })
  const attempting = Promise.resolve()
    .then(async (): Promise<StructuredAgentSessionResumeOutcome> => {
      let result: StructuredAgentSessionResumeOutcome = failedStructuredAgentSessionStart()
      for (let number = 0; number < 5; number++) {
        throwIfSignalAborted(acquire.signal)
        if (attempts.pastCeiling(registeredAt)) {
          // A replay the ceiling stopped ends with the answer it was replaying.
          result = (!result.ok && replay.refuse(result, 'pastCeiling')) || {
            ...failedStructuredAgentSessionStart(),
            expired: true
          }
          break
        }
        const lock = structuredAgentSessionStartFlightLock({
          sessionId,
          attemptId,
          signal: acquire.signal,
          flights,
          serialize: context.serialize
        })
        const stillQueued = await lock.commit(async () =>
          structuredAgentSessionStartStillQueued(context.sessions.get(sessionId), startedFor)
        )
        if (!stillQueued) {
          return replay.settled({ ...failedStructuredAgentSessionStart(), aborted: true })
        }
        // A replay launches only on the account it was allowed for; any other ends it as its answer.
        result = replay.fenced(await run(lock, attemptId, replay.accountFence()))
        // An acquisition's refusal arrives only once its cleanup proved the child gone.
        let opened: StructuredAgentSessionProviderChildIdentity | null = null
        if (result.ok) {
          // The child's open owns its outcome; readiness ends once that open gave it.
          const ready = await lock.wait(handle.ended)
          throwIfSignalAborted(acquire.signal)
          if (ready === 'ready') {
            return replay.settled(result)
          }
          const owned = handle.result
          opened = owned.child
          const generation = owned.child?.generation
          // A kept agent that had ended before it was reattached only showed its output: no
          // start failed, and a send waiting on it goes to a fresh agent.
          result =
            generation && context.deps.adapter.endedBeforeAcquire?.(sessionId, generation)
              ? { ...failedStructuredAgentSessionStart(), aborted: true }
              : await lock.commit(async () =>
                  structuredAgentSessionOpenFailure(context.sessions.get(sessionId), owned)
                )
        }
        replay.settled(result)
        // The last attempt has none after it to start in Ask.
        const fellBack =
          number < 4 && (await fallBackFromRefusedAuto(context, sessionId, result, lock, opened))
        if (result.ok || result.aborted || result.expired || (!result.retry && !fellBack)) {
          break
        }
        // An allowance already spent ends the start before the attempt cap or a new key does.
        const refused =
          !fellBack && result.replayOnce !== undefined
            ? replay.admission(result, number, children)
            : undefined
        if (refused || (!fellBack && result.replayOnce === undefined && number === 4)) {
          result = refused ?? result
          break
        }
        attempts.abandon(sessionId, attemptId)
        if (!fellBack) {
          await waitForPromiseWithSignal(delay(100 * 2 ** number), acquire.signal)
          throwIfSignalAborted(acquire.signal)
        }
        // Rechecked here, where the next attempt starts, so the backoff cannot hide an account switch.
        const unconfirmed = await replay.confirm(result)
        if (unconfirmed) {
          result = unconfirmed
          break
        }
        attemptId = randomUUID()
        handle = attempts.begin(sessionId, attemptId, registeredAt)
        register()
      }
      return result
    })
    .catch((error: unknown): StructuredAgentSessionResumeOutcome => {
      replay.settled(acquire.signal.aborted ? 'stopped' : failedStructuredAgentSessionStart())
      if (!acquire.signal.aborted) {
        context.deps.logger.warn('starting the agent failed', {
          scope: 'agent-start',
          sessionId,
          error
        })
        return {
          ...failedStructuredAgentSessionStart(),
          failure: agentSessionFailureFact('hostFault')
        }
      }
      return failedStructuredAgentSessionStart()
    })
  flights.trackAttempt(sessionId, attempting)
  let recorded: Promise<void> = Promise.resolve()
  // Stop, close, quit, the deadline and the contract guard decide the start at once, even while
  // its attempt or the session's serialized work is still held; late attempt work fails the
  // flight's commit check. Instruction recovery holds the send until the failure is durable
  // and reports an unknown outcome if the deadline expires during that write.
  const outcome = Promise.race([
    attempting,
    stoppedStructuredAgentSessionStartSignal(acquire.signal)
  ])
    .then(async (result): Promise<StructuredAgentSessionResumeOutcome> => {
      const settled =
        result.ok || !acquire.signal.aborted
          ? result
          : stoppedStructuredAgentSessionStart(acquire.signal.reason)
      if (!settled.ok && !settled.aborted && (startedFor !== undefined || children.length > 0)) {
        const key = { generation: children.at(-1)?.generation, startedFor, attemptId }
        const write = () =>
          recordStructuredAgentSessionFlightFailure(context, sessionId, settled, key)
        if (settled.failure?.instructionRecovery) {
          const settling = settleInstructionRecoveryFailure(
            context,
            sessionId,
            startedFor,
            children,
            write,
            settled.failure
          )
          recorded = settling.then(() => {})
          return (
            (await waitForPromiseWithSignal(settling, acquire.signal).catch(
              instructionRecoveryOutcomeUnknown
            )) ?? settled
          )
        }
        recorded = context.serialize(sessionId, write).catch((error: unknown) =>
          context.deps.logger.warn('recording a failed start did not finish', {
            scope: 'agent-start',
            sessionId,
            error
          })
        )
      }
      return settled
    })
    .finally(() => {
      endRecoveryDeadline()
      acquire.end()
      flights.end(sessionId, attemptId)
      attempts.abandon(sessionId, attemptId)
      context.publishStatus(sessionId)
    })
  context.tasks.trackAttach(outcome.then(() => Promise.all([attempting, recorded])))
  register()
  return outcome
}

function stoppedStructuredAgentSessionStartSignal(
  signal: AbortSignal
): Promise<StructuredAgentSessionResumeOutcome> {
  return new Promise((resolve) => {
    const stopped = (): void => resolve(stoppedStructuredAgentSessionStart(signal.reason))
    if (signal.aborted) {
      stopped()
      return
    }
    signal.addEventListener('abort', stopped, { once: true })
  })
}

async function recordStructuredAgentSessionFlightFailure(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  settled: Extract<StructuredAgentSessionResumeOutcome, { ok: false }>,
  key: { generation: string | null | undefined; startedFor: string | undefined; attemptId: string }
): Promise<void> {
  const session = context.sessions.get(sessionId)
  if (!session) {
    return
  }
  const record = context.deps.store.getRecord(sessionId)
  const failure = failedStart(record, settled)
  await recordStructuredAgentSessionStartFailure(
    { journal: session.journal, fence: record?.lease.runtimeFence ?? 0 },
    {
      startKey: key.generation ?? failure.startKey ?? key.startedFor ?? key.attemptId,
      ...structuredAgentSessionStartFailure(
        failure.cause,
        structuredAgentSessionFailureWordsContext(record)
      )
    },
    key.startedFor ?? null
  )
}

export function failedStructuredAgentSessionStart(): Extract<
  StructuredAgentSessionResumeOutcome,
  { ok: false }
> {
  return {
    ok: false,
    refusal: refuseUnclassified(
      'agent_session_owner_restart_failed',
      agentSessionWriteNoticeEnglish(['restartFailed'])
    )
  }
}

export async function structuredAgentSessionStartStillQueued(
  session: Pick<StructuredAgentSessionHostSession, 'journal'> | undefined,
  startedFor: string | undefined
): Promise<boolean> {
  if (startedFor === undefined) {
    return true
  }
  if (!session || hasUnsettledStart(session.journal, startedFor)) {
    return false
  }
  const entry = await session.journal.reads.submission(startedFor)
  const input = structuredAgentSessionHandingOver(session.journal).get(startedFor)?.input
  return (
    entry !== undefined &&
    (isQueuedAgentJournalSubmission(entry) ||
      (entry.dispatchState === 'pending' &&
        input?.unadmitted === true &&
        input.signal?.aborted !== true))
  )
}

/** A safe verdict replays only once this child's exit is proven; no verdict replays nothing. */
function structuredAgentSessionOpenFailure(
  session: Pick<StructuredAgentSessionHostSession, 'child' | 'lastEndedChild'> | undefined,
  {
    child,
    failure
  }: {
    child: StructuredAgentSessionProviderChildIdentity | null
    failure?: AgentSessionStartFailure
  }
): StructuredAgentSessionResumeOutcome {
  const exitProven = providerChildExitProven(session, child)
  // A verdict replayed at most once needs no exit proof to end as its own answer.
  if (
    !child ||
    !failure ||
    (failure.retry === 'safe' && !exitProven && failure.replayOnce === undefined)
  ) {
    return refusedStructuredAgentSessionStart(
      'agent_session_ownership_unknown',
      { reason: 'ownerUnproven' },
      'The previous agent process could not be verified as stopped.'
    )
  }
  return {
    ...failedStructuredAgentSessionStart(),
    startKey: child.generation,
    failure: failure.fact,
    ...(failure.replayOnce === undefined ? {} : { replayOnce: failure.replayOnce }),
    retry: failure.retry === 'safe' && exitProven
  }
}

/** The deadline keeps its own outcome; a broken adapter contract fails the start; anything else
 *  stopping it is cancellation. */
function stoppedStructuredAgentSessionStart(
  reason: unknown
): Extract<StructuredAgentSessionResumeOutcome, { ok: false }> {
  const base = failedStructuredAgentSessionStart()
  return reason instanceof BotInstructionRecoveryDeadline
    ? {
        ...base,
        failure: agentSessionFailureFact('startFailed', {
          instructionRecovery: 'timeout',
          neverReachedAgent: true
        })
      }
    : isStructuredAgentSessionStartupExpired(reason)
      ? { ...base, expired: true }
      : isStructuredAgentSessionStartupContractBreach(reason)
        ? { ...base, failure: agentSessionFailureFact('providerStartFailed') }
        : { ...base, aborted: true }
}
