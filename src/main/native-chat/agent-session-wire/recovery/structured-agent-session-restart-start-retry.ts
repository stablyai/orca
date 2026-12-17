import { captureRestartAccount } from '../../../antigravity/agy-restart-selection'
import { agentSessionAccountHomesEqual } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import * as retryWave from './structured-agent-session-restart-retry-wave'
import type * as hostTypes from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionRestartAudience as Audience } from './structured-agent-session-restart-resume-set'
import { AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { restartNoteWriter } from './structured-agent-session-continuation-verdict'
import * as refusals from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import * as cont from './structured-agent-session-restart-continuation'
import { createRestartVerdictTracker } from './structured-agent-session-restart-verdict-deadline'
import type { RestartContinuationOptions } from './structured-agent-session-restart-resume-contract'
import type { createRestartResumeProgress } from './structured-agent-session-restart-resume-progress'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

export type RestartStartRetry = retryWave.RestartStartRetry

const delays = [60_000, 180_000]

export function createRestartStartRetries(
  recordOf: (id: string) => AgentSessionRecord | null,
  retry: (wave: ReadonlyMap<string, RestartStartRetry>) => Promise<unknown>,
  logger: StructuredAgentSessionLogger,
  launchAccountHome: hostTypes.StructuredAgentSessionHostDeps['launchAccountHome'],
  sessionOf: (
    id: string
  ) => Pick<hostTypes.StructuredAgentSessionHostSession, 'retryFence'> | undefined
) {
  const pending = new Map<string, RestartStartRetry>()

  function cancel(id: string): void {
    const t = pending.get(id)
    if (!t) {
      return
    }
    t.cancelled = true
    t.withdraw?.()
    // Once admitted, let the delivery verdict decide whether a gone report is safe.
    if (!t.admitted) {
      t.restartAccount = undefined
      t.result.resolve(false)
      pending.delete(id)
    }
  }
  function current(id: string, t: RestartStartRetry): boolean {
    const r = !t.cancelled && pending.get(id) === t && recordOf(id)
    return (
      !!r &&
      retryWave.identityOf(r) === t.identity &&
      t.restartAccount?.unchanged() !== false &&
      (t.fence === undefined || t.fence === r.lease.runtimeFence)
    )
  }
  async function account(id: string) {
    const r = recordOf(id)
    try {
      return r ? ((await launchAccountHome?.(r, 'identity')) ?? null) : undefined
    } catch {
      return undefined
    }
  }
  async function wanted(id: string, t: RestartStartRetry) {
    const h = await account(id)
    const ok =
      h === null
        ? t.account === null
        : h && t.account && agentSessionAccountHomesEqual(h, t.account)
    return !!ok && current(id, t)
  }
  const waves = retryWave.createRetryWaves(pending, retry, cancel, logger)
  const stop = waves.stopSignal
  async function begin({ sessionId, teardownId }: AgentSessionResumeMarker) {
    const r = !stop.aborted && recordOf(sessionId)
    if (!r) {
      return undefined
    }
    cancel(sessionId)
    const t: RestartStartRetry = {
      result: Promise.withResolvers<boolean>(),
      attempt: 0,
      teardownId,
      identity: retryWave.identityOf(r),
      ...(r.provider === 'antigravity' ? { restartAccount: captureRestartAccount() } : {})
    }
    pending.set(sessionId, t)
    return ((t.account = await account(sessionId)), t)
  }
  function defer(id: string, t: RestartStartRetry): boolean {
    // This attempt may have acquired a new lease. Pin its fence across the wait.
    const r = recordOf(id)
    if (!r || delays[t.attempt] === undefined) {
      return false
    }
    t.fence = r.lease.runtimeFence
    return (t.deferred = t.account !== undefined && current(id, t))
  }
  return {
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
      waves.abort()
      for (const ticket of pending.values()) {
        ticket.restartAccount = undefined
        ticket.withdraw?.()
        ticket.result.resolve(true)
      }
      pending.clear()
    },
    batch(
      continuationHost: cont.StructuredAgentSessionContinuationHost,
      progress: ReturnType<typeof createRestartResumeProgress>,
      options: RestartContinuationOptions | undefined,
      sessionIds: readonly string[] | undefined,
      audience?: Audience,
      answerWaitMs?: number
    ) {
      const tickets = new Map(options?.startRetry)
      const cancelled = new Set<string>()
      const startedIds = new Set<string>()
      const claim =
        !options?.automatic && !options?.startRetry
          ? waves.takeOver(
              tickets,
              sessionIds,
              (id) => {
                const r = recordOf(id)
                return !!r && (!audience || audience(r.provider))
              },
              delays.length
            )
          : undefined
      if (claim?.requested && sessionIds && claim.requested.length !== sessionIds.length) {
        progress.skipExcluded(
          sessionIds,
          claim.requested.map((sessionId) => ({ sessionId }))
        )
      }
      const writeNote = restartNoteWriter(continuationHost)
      const note = (id: string) =>
        writeNote(id, AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE, 'error').catch(() =>
          logger.warn('writing a restart failure note failed', {
            scope: 'restart-retry-note',
            sessionId: id
          })
        )
      const continued: cont.StructuredAgentSessionContinuationOutcome[] = []
      const recordOutcome = (outcome: cont.StructuredAgentSessionContinuationOutcome): void => {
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
      const tracker = createRestartVerdictTracker(recordOutcome, answerWaitMs, stop, (id) =>
        cancelled.add(id)
      )
      return {
        continued,
        cancelled,
        released: claim?.released,
        requested: claim ? claim.requested : sessionIds,
        takenOver: !options?.startRetry && tickets.size ? [...tickets.keys()] : undefined,
        settleWithinDeadline: tracker.settleWithinDeadline,
        start: async (marker: AgentSessionResumeMarker, continuationId: string) => {
          const id = marker.sessionId
          const ticket = tickets.get(id) ?? (options?.automatic ? await begin(marker) : undefined)
          if (stop.aborted) {
            return void cancelled.add(id)
          }
          if (ticket) {
            startedIds.add(id)
            tickets.set(id, ticket)
          }
          const started = await cont.startStructuredAgentSessionContinuation(
            cont.continuationDeps(
              continuationHost,
              async () => {
                const ok = !stop.aborted && (await continuationHost.stillResumable(marker))
                if (stop.aborted || !ok) {
                  return (stop.aborted && cancelled.add(id), false)
                }
                if (ticket) {
                  let [gate, stale]: [Promise<void>, boolean | undefined] = [
                    waves.dismissal(),
                    false
                  ]
                  do {
                    gate = waves.dismissal()
                    await gate
                    stale =
                      pending.get(id) !== ticket ||
                      (options?.startRetry &&
                        (ticket.teardownId !== marker.teardownId || !(await wanted(id, ticket))))
                  } while (!stale && gate !== waves.dismissal())
                  const owner = options?.startRetry && ticket.account ? sessionOf(id) : null
                  // A retry with no live chat to hold its account fence never sends.
                  if (stale || pending.get(id) !== ticket || owner === undefined) {
                    return (cancelled.add(id), false)
                  }
                  if (owner && ticket.account) {
                    owner.retryFence = { messageId: continuationId, home: ticket.account }
                  }
                  ticket.withdraw = ticket.note = undefined
                  ticket.admitted = true
                }
                return true
              },
              {
                ...tracker,
                deferRefusedNote: () => !!ticket && defer(id, ticket),
                handoverSignal: stop,
                ...(ticket?.restartAccount ? { restartAccount: ticket.restartAccount } : {})
              }
            ),
            id,
            marker,
            continuationId
          )
          if ('done' in started) {
            recordOutcome(started.done)
            const { outcome, reason, refusal } = started.done
            if (outcome === 'refused') {
              // Preserve refusal details beside the filed code.
              throw refusal
                ? new refusals.AgentSessionRefusalError(
                    refusals.agentSessionRefusalFromReference(refusal, refusal.code)
                  )
                : new Error(reason ?? 'agent_session_continuation_refused')
            }
            return
          }
          tracker.track(id, started)
        },
        schedule(filed: ReadonlySet<string>) {
          const wave = new Map<string, RestartStartRetry>()
          for (const { sessionId, transientStart } of continued) {
            const t = tickets.get(sessionId)
            if (t?.deferred && transientStart && filed.has(sessionId) && current(sessionId, t)) {
              wave.set(sessionId, {
                ...t,
                deferred: false,
                attempt: t.attempt + 1,
                note: () => note(sessionId)
              })
            }
          }
          const first = wave.values().next().value
          if (first) {
            waves.schedule(wave, delays[first.attempt - 1])
          }
        },
        async finish() {
          tracker.abort()
          for (const [id, t] of tickets) {
            if (pending.get(id) !== t) {
              continue
            }
            t.admitted = false
            cancel(id)
            if (
              t.deferred ||
              ((cancelled.has(id) || (!startedIds.has(id) && t.note)) &&
                t.fence === recordOf(id)?.lease.runtimeFence)
            ) {
              await note(id)
            }
          }
        }
      }
    }
  }
}
