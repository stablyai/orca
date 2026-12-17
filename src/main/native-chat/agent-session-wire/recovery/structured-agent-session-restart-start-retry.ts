import { captureRestartAccount } from '../../../antigravity/agy-restart-selection'
import { agentSessionAccountHomesEqual } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  createRetryWaves,
  identityOf,
  type RestartStartRetry
} from './structured-agent-session-restart-retry-wave'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionRestartAudience as Audience } from './structured-agent-session-restart-resume-set'
import { AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { restartNoteWriter } from './structured-agent-session-continuation-verdict'
import {
  AgentSessionRefusalError,
  agentSessionRefusalFromReference
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  continuationDeps,
  startStructuredAgentSessionContinuation,
  type StructuredAgentSessionContinuationHost,
  type StructuredAgentSessionContinuationOutcome
} from './structured-agent-session-restart-continuation'
import { createRestartVerdictTracker } from './structured-agent-session-restart-verdict-deadline'
import type { RestartContinuationOptions } from './structured-agent-session-restart-resume-contract'
import type { createRestartResumeProgress } from './structured-agent-session-restart-resume-progress'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

export type { RestartStartRetry }

const delays = [60_000, 180_000]

export function createRestartStartRetries(
  recordOf: (id: string) => AgentSessionRecord | null,
  retry: (wave: ReadonlyMap<string, RestartStartRetry>) => Promise<unknown>,
  logger: StructuredAgentSessionLogger,
  launchAccountHome: StructuredAgentSessionHostDeps['launchAccountHome']
) {
  const pending = new Map<string, RestartStartRetry>()
  let disposed = false

  function cancel(id: string): void {
    const ticket = pending.get(id)
    if (!ticket) {
      return
    }
    ticket.cancelled = true
    ticket.withdraw?.()
    // Once admitted, let the delivery verdict decide whether a gone report is safe.
    if (ticket.admitted) {
      return
    }
    ticket.restartAccount = undefined
    ticket.result.resolve(false)
    pending.delete(id)
  }

  function current(id: string, ticket: RestartStartRetry): boolean {
    const record = !ticket.cancelled && pending.get(id) === ticket && recordOf(id)
    return (
      !!record &&
      identityOf(record) === ticket.identity &&
      ticket.restartAccount?.unchanged() !== false &&
      (ticket.fence === undefined || ticket.fence === record.lease.runtimeFence)
    )
  }

  async function account(id: string) {
    const record = recordOf(id)
    if (!record) {
      return undefined
    }
    try {
      return (await launchAccountHome?.(record, 'identity')) ?? null
    } catch {
      return undefined
    }
  }
  async function wanted(id: string, ticket: RestartStartRetry) {
    const home = await account(id)
    return (
      (home === null
        ? ticket.account === null
        : home && ticket.account && agentSessionAccountHomesEqual(home, ticket.account)) &&
      current(id, ticket)
    )
  }

  const waves = createRetryWaves(pending, retry, cancel, logger)
  const retries = {
    ...waves,
    stop(id: string) {
      const ticket = pending.get(id)
      cancel(id)
      if (ticket && !ticket.admitted && ticket.note) {
        void waves.track(ticket.note())
      }
    },
    result: (id: string) => pending.get(id)?.result.promise,
    dispose() {
      disposed = true
      waves.abort()
      for (const ticket of pending.values()) {
        ticket.restartAccount = undefined
        ticket.withdraw?.()
        ticket.result.resolve(true)
      }
      pending.clear()
    },
    async begin({ sessionId, teardownId }: AgentSessionResumeMarker) {
      const record = !disposed && recordOf(sessionId)
      if (!record) {
        return undefined
      }
      cancel(sessionId)
      const ticket: RestartStartRetry = {
        result: Promise.withResolvers<boolean>(),
        attempt: 0,
        teardownId,
        identity: identityOf(record),
        ...(record.provider === 'antigravity' ? { restartAccount: captureRestartAccount() } : {})
      }
      pending.set(sessionId, ticket)
      ticket.account = await account(sessionId)
      return ticket
    },
    defer(id: string, ticket: RestartStartRetry): boolean {
      // This attempt may have acquired a new lease. Pin its fence across the wait.
      const record = recordOf(id)
      if (!record || delays[ticket.attempt] === undefined) {
        return false
      }
      ticket.fence = record.lease.runtimeFence
      ticket.deferred = ticket.account !== undefined && current(id, ticket)
      return ticket.deferred
    }
  }
  return {
    ...retries,
    batch(
      continuationHost: StructuredAgentSessionContinuationHost,
      progress: ReturnType<typeof createRestartResumeProgress>,
      options: RestartContinuationOptions | undefined,
      sessionIds: readonly string[] | undefined,
      audience?: Audience,
      answerWaitMs?: number
    ) {
      const tickets = new Map(options?.startRetry)
      const cancelled = new Set<string>()
      const startedIds = new Set<string>()
      const manual = !options?.automatic && !options?.startRetry
      const eligible = (id: string) => {
        const record = recordOf(id)
        return !!record && (!audience || audience(record.provider))
      }
      const claim = manual
        ? waves.takeOver(tickets, sessionIds, eligible, delays.length)
        : undefined
      const kept = claim?.requested
      if (kept && sessionIds && kept.length !== sessionIds.length) {
        const admitted = kept.map((sessionId) => ({ sessionId }))
        progress.skipExcluded(sessionIds, admitted)
      }
      const note = (id: string) =>
        restartNoteWriter(continuationHost)(
          id,
          AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE,
          'error'
        ).catch(() =>
          logger.warn('writing a restart failure note failed', {
            scope: 'restart-retry-note',
            sessionId: id
          })
        )
      const continued: StructuredAgentSessionContinuationOutcome[] = []
      const recordOutcome = (outcome: StructuredAgentSessionContinuationOutcome): void => {
        const ticket = tickets.get(outcome.sessionId)
        if (ticket) {
          ticket.admitted = false
          if (outcome.outcome !== 'refused') {
            ticket.result.resolve(true)
          }
        }
        continued.push(outcome)
        progress.verdict(outcome)
      }
      const waveSignal = options?.startRetry ? waves.stopSignal : undefined
      const verdictTracker = createRestartVerdictTracker(
        recordOutcome,
        answerWaitMs,
        waveSignal,
        (id) => cancelled.add(id)
      )
      return {
        continued,
        cancelled,
        released: claim?.released,
        requested: claim ? claim.requested : sessionIds,
        takenOver: !options?.startRetry && tickets.size ? [...tickets.keys()] : undefined,
        settleWithinDeadline: verdictTracker.settleWithinDeadline,
        start: async (marker: AgentSessionResumeMarker, continuationId: string) => {
          const ticket =
            tickets.get(marker.sessionId) ??
            (options?.automatic ? await retries.begin(marker) : undefined)
          if (ticket) {
            startedIds.add(marker.sessionId)
            tickets.set(marker.sessionId, ticket)
          }
          const started = await startStructuredAgentSessionContinuation(
            continuationDeps(
              continuationHost,
              async () => {
                if (!(await continuationHost.stillResumable(marker))) {
                  return false
                }
                if (ticket) {
                  let gate
                  let stale
                  do {
                    gate = waves.dismissal()
                    await gate
                    stale =
                      pending.get(marker.sessionId) !== ticket ||
                      (options?.startRetry &&
                        (ticket.teardownId !== marker.teardownId ||
                          !(await wanted(marker.sessionId, ticket))))
                  } while (!stale && gate !== waves.dismissal())
                  if (stale || pending.get(marker.sessionId) !== ticket) {
                    cancelled.add(marker.sessionId)
                    return false
                  }
                  ticket.withdraw = undefined
                  ticket.note = undefined
                  ticket.retryId = options?.startRetry ? continuationId : undefined
                  ticket.admitted = true
                }
                return true
              },
              {
                ...verdictTracker,
                deferRefusedNote: () => !!ticket && retries.defer(marker.sessionId, ticket),
                ...(waveSignal ? { handoverSignal: waveSignal } : {}),
                ...(ticket?.restartAccount ? { restartAccount: ticket.restartAccount } : {})
              }
            ),
            marker.sessionId,
            marker,
            continuationId
          )
          if ('done' in started) {
            recordOutcome(started.done)
            const { outcome, reason, refusal } = started.done
            if (outcome === 'refused') {
              // Preserve refusal details beside the filed code.
              throw refusal
                ? new AgentSessionRefusalError(
                    agentSessionRefusalFromReference(refusal, refusal.code)
                  )
                : new Error(reason ?? 'agent_session_continuation_refused')
            }
            return
          }
          verdictTracker.track(marker.sessionId, started)
        },

        schedule(filed: ReadonlySet<string>) {
          const wave = new Map<string, RestartStartRetry>()
          for (const { sessionId, transientStart } of continued) {
            const ticket = tickets.get(sessionId)
            if (
              ticket?.deferred &&
              transientStart &&
              filed.has(sessionId) &&
              current(sessionId, ticket)
            ) {
              wave.set(sessionId, {
                ...ticket,
                deferred: false,
                attempt: ticket.attempt + 1,
                note: () => note(sessionId)
              })
            }
          }
          const first = wave.values().next().value
          if (first) {
            retries.schedule(wave, delays[first.attempt - 1])
          }
        },
        async finish() {
          verdictTracker.abort()
          for (const [id, ticket] of tickets) {
            if (pending.get(id) !== ticket) {
              continue
            }
            ticket.admitted = false
            cancel(id)
            if (
              ticket.deferred ||
              ((cancelled.has(id) || (!startedIds.has(id) && ticket.note)) &&
                ticket.fence === recordOf(id)?.lease.runtimeFence)
            ) {
              await note(id)
            }
          }
        }
      }
    }
  }
}
