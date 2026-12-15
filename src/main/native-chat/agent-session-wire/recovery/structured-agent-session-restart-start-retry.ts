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
  attempt: number
  teardownId: string
  identity: string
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
    record.provider === 'antigravity' ? AGY_HOST_SELECTION.selectionRevision() : undefined
  ])
}

export function createRestartStartRetries(
  recordOf: (id: string) => AgentSessionRecord | null,
  retry: (id: string, ticket: RestartStartRetry) => Promise<unknown>,
  logger: StructuredAgentSessionLogger
) {
  const pending = new Map<string, RestartStartRetry>()
  let disposed = false

  function cancel(id: string): void {
    clearTimeout(pending.get(id)?.timer)
    pending.delete(id)
  }

  function current(id: string, ticket: RestartStartRetry): boolean {
    if (pending.get(id) !== ticket) {
      return false
    }
    const record = recordOf(id)
    return (
      !!record &&
      identityOf(record) === ticket.identity &&
      (ticket.fence === undefined || ticket.fence === record.lease.runtimeFence)
    )
  }

  const retries = {
    cancel,
    ids: () => pending.keys(),
    dispose() {
      disposed = true
      for (const id of pending.keys()) {
        cancel(id)
      }
    },
    begin({ sessionId, teardownId }: AgentSessionResumeMarker): RestartStartRetry | undefined {
      const record = recordOf(sessionId)
      if (disposed || !record) {
        return undefined
      }
      cancel(sessionId)
      const ticket = { attempt: 0, teardownId, identity: identityOf(record) }
      pending.set(sessionId, ticket)
      return ticket
    },
    wanted(marker: AgentSessionResumeMarker, ticket: RestartStartRetry) {
      return ticket.teardownId === marker.teardownId && current(marker.sessionId, ticket)
    },
    defer(id: string, ticket: RestartStartRetry): boolean {
      // This attempt may have acquired a new lease. Pin its fence across the wait.
      const record = recordOf(id)
      if (!record || delays[ticket.attempt] === undefined) {
        return false
      }
      ticket.fence = record.lease.runtimeFence
      return current(id, ticket)
    },
    schedule(id: string, ticket: RestartStartRetry) {
      const delay = delays[ticket.attempt]
      if (delay === undefined || !current(id, ticket)) {
        return
      }
      const next = { ...ticket, attempt: ticket.attempt + 1 }
      next.timer = setTimeout(async () => {
        try {
          if (current(id, next)) {
            await retry(id, next)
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
    },
    finish(id: string, ticket: RestartStartRetry) {
      if (pending.get(id) === ticket) {
        cancel(id)
      }
    }
  }
  return {
    ...retries,
    batch(
      continuationHost: StructuredAgentSessionContinuationHost,
      progress: ReturnType<typeof createRestartResumeProgress>,
      sessionIds: readonly string[] | undefined,
      options: RestartContinuationOptions | undefined,
      answerWaitMs?: number
    ) {
      const tickets = new Map<string, RestartStartRetry>()
      if (!options?.automatic && !options?.startRetry) {
        for (const id of sessionIds ?? []) {
          retries.cancel(id)
        }
      }
      const continued: StructuredAgentSessionContinuationOutcome[] = []
      const recordOutcome = (outcome: StructuredAgentSessionContinuationOutcome): void => {
        continued.push(outcome)
        progress.verdict(outcome)
      }
      const verdictTracker = createRestartVerdictTracker(recordOutcome, answerWaitMs)
      return {
        continued,
        settleWithinDeadline: verdictTracker.settleWithinDeadline,
        start: async (marker: AgentSessionResumeMarker, continuationId: string) => {
          const ticket =
            options?.startRetry ?? (options?.automatic ? retries.begin(marker) : undefined)
          if (ticket) {
            tickets.set(marker.sessionId, ticket)
          }
          const started = await startStructuredAgentSessionContinuation(
            continuationDeps(
              continuationHost,
              async () =>
                (await continuationHost.stillResumable(marker)) &&
                (!options?.startRetry || retries.wanted(marker, options.startRetry)),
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
            if (ticket && outcome.transientStart && ticket.fence !== undefined) {
              retries.schedule(outcome.sessionId, ticket)
            }
          }
        },
        finish() {
          for (const [id, ticket] of tickets) {
            retries.finish(id, ticket)
          }
          verdictTracker.abort()
        }
      }
    }
  }
}
