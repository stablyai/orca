import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionRestartAudience } from './structured-agent-session-restart-resume-set'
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
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

const delays = [60_000, 180_000]

export type RestartStartRetry = {
  result: PromiseWithResolvers<boolean>
  attempt: number
  teardownId: string
  identity: string
  account?: string
  deferred?: boolean
  admitted?: boolean
  cancelled?: boolean
  fence?: number
  timer?: ReturnType<typeof setTimeout>
}

function identityOf(record: AgentSessionRecord): string {
  return JSON.stringify([
    record.provider,
    record.accountHome,
    record.location,
    record.options,
    record.permissionMode,
    record.sleptAt,
    record.provider === 'antigravity' ? AGY_HOST_SELECTION.selectionRevision() : undefined
  ])
}

export function createRestartStartRetries(
  recordOf: (id: string) => AgentSessionRecord | null,
  retry: (id: string, ticket: RestartStartRetry) => Promise<unknown>,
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
    clearTimeout(ticket.timer)
    // Once admitted, let the delivery verdict decide whether a gone report is safe.
    if (ticket.admitted) {
      return
    }
    ticket.result.resolve(false)
    pending.delete(id)
  }

  function current(id: string, ticket: RestartStartRetry): boolean {
    if (ticket.cancelled || pending.get(id) !== ticket) {
      return false
    }
    const record = recordOf(id)
    return (
      !!record &&
      identityOf(record) === ticket.identity &&
      (ticket.fence === undefined || ticket.fence === record.lease.runtimeFence)
    )
  }

  async function account(id: string): Promise<string | undefined> {
    const record = recordOf(id)
    if (!record) {
      return undefined
    }
    try {
      return JSON.stringify((await launchAccountHome?.(record, 'identity')) ?? record.accountHome)
    } catch {
      return undefined
    }
  }
  async function wanted(id: string, ticket: RestartStartRetry) {
    return (
      ticket.account !== undefined && ticket.account === (await account(id)) && current(id, ticket)
    )
  }

  const retries = {
    cancel,
    result: (id: string) => pending.get(id)?.result.promise,
    cancelFor(
      ids: readonly string[] | undefined,
      audience?: StructuredAgentSessionRestartAudience
    ) {
      for (const id of ids ?? pending.keys()) {
        const record = recordOf(id)
        if (!audience || (record && audience(record.provider))) {
          cancel(id)
        }
      }
    },
    dispose() {
      disposed = true
      for (const id of pending.keys()) {
        cancel(id)
      }
    },
    async begin({
      sessionId,
      teardownId
    }: AgentSessionResumeMarker): Promise<RestartStartRetry | undefined> {
      const record = recordOf(sessionId)
      if (disposed || !record) {
        return undefined
      }
      cancel(sessionId)
      const ticket: RestartStartRetry = {
        result: Promise.withResolvers<boolean>(),
        attempt: 0,
        teardownId,
        identity: identityOf(record)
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
    },
    schedule(id: string, ticket: RestartStartRetry, note: () => Promise<void>) {
      const delay = delays[ticket.attempt]
      if (delay === undefined || !current(id, ticket)) {
        return
      }
      const next = { ...ticket, deferred: false, attempt: ticket.attempt + 1 }
      next.timer = setTimeout(async () => {
        try {
          if (await wanted(id, next)) {
            await retry(id, next)
          } else if (pending.get(id) === next && recordOf(id)) {
            await note()
          }
        } catch {
          logger.warn('retrying a restart continuation failed', {
            scope: 'restart-start-retry',
            sessionId: id
          })
        } finally {
          if (pending.get(id) === next) {
            cancel(id)
          }
        }
      }, delay)
      next.timer.unref?.()
      pending.set(id, next)
    }
  }
  return {
    ...retries,
    batch(
      continuationHost: StructuredAgentSessionContinuationHost,
      progress: ReturnType<typeof createRestartResumeProgress>,
      options: RestartContinuationOptions | undefined,
      answerWaitMs?: number
    ) {
      const tickets = new Map<string, RestartStartRetry>()
      let cancelled = false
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
        }
        if (outcome.outcome !== 'refused') {
          tickets.get(outcome.sessionId)?.result.resolve(true)
        }
        continued.push(outcome)
        progress.verdict(outcome)
      }
      const verdictTracker = createRestartVerdictTracker(recordOutcome, answerWaitMs)
      return {
        continued,
        cancelled: () => cancelled,
        settleWithinDeadline: verdictTracker.settleWithinDeadline,
        start: async (marker: AgentSessionResumeMarker, continuationId: string) => {
          const ticket =
            options?.startRetry ?? (options?.automatic ? await retries.begin(marker) : undefined)
          if (ticket) {
            tickets.set(marker.sessionId, ticket)
          }
          const started = await startStructuredAgentSessionContinuation(
            continuationDeps(
              continuationHost,
              async () => {
                if (!(await continuationHost.stillResumable(marker))) {
                  return false
                }
                const retry = options?.startRetry
                cancelled =
                  !!retry &&
                  (retry.teardownId !== marker.teardownId ||
                    !(await wanted(marker.sessionId, retry)))
                if (retry && !cancelled) {
                  retry.admitted = true
                }
                return !cancelled
              },
              {
                ...verdictTracker,
                deferRefusedNote: () => !!ticket && retries.defer(marker.sessionId, ticket)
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

        schedule() {
          for (const outcome of continued) {
            const ticket = tickets.get(outcome.sessionId)
            if (ticket && outcome.transientStart && ticket.deferred) {
              retries.schedule(outcome.sessionId, ticket, () => note(outcome.sessionId))
            }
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
            if (ticket.deferred || cancelled) {
              await note(id)
            }
          }
        }
      }
    }
  }
}
