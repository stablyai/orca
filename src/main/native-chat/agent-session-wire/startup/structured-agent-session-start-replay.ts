// A verdict an adapter allows to run again only once: a send's start spends its allowance at most
// once, and every start that does not replay it ends with the verdict's own words.

import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-agent-start'
import type { AgentSessionStartReplayKey } from './structured-agent-session-start-failure'
import type { StructuredAgentSessionStartFlightChild } from './structured-agent-session-start-flight'

type FailedStart = Extract<StructuredAgentSessionResumeOutcome, { ok: false }>

/** Why a send's start did not replay a verdict allowed once: closed names, safe to log. */
type StructuredAgentSessionReplayRefusal =
  | 'notSendStart'
  | 'spent'
  | 'pastCeiling'
  | 'accountChanged'
  | 'lastAttempt'
  | 'exitUnproven'

/** A replay admitted and not yet settled: its key, and the account home its answer came from. */
type PendingReplay = { key: AgentSessionStartReplayKey; launched?: AgentSessionAccountHome }

/** One start's single-use replay allowances. Only a send's start spends one; any other start, a
 *  spent key, the ceiling, another account, the last attempt or an exit not proven ends with the
 *  verdict's own words, as a final answer. Each decision and the replay's outcome are logged by
 *  closed name only: never the account, its folder, a credential or the agent's text. */
export function structuredAgentSessionStartReplay(
  context: Pick<StructuredAgentSessionAttachContext, 'deps'>,
  sessionId: string,
  startedFor: string | undefined,
  start: { signal: AbortSignal; pastCeiling: () => boolean; remainingMs: () => number }
) {
  const spent = new Set<AgentSessionStartReplayKey>()
  let pending: PendingReplay | undefined
  const log = (
    replay: AgentSessionStartReplayKey,
    fields: { decision: StructuredAgentSessionReplayRefusal | 'replay' } | { outcome: string }
  ): void =>
    context.deps.logger.warn('a start answered that it may run once more', {
      scope: 'start-replay',
      sessionId,
      replay,
      ...fields
    })
  /** The start ends with the verdict it would have replayed, as a final answer. */
  const refuse = (
    result: FailedStart,
    key: AgentSessionStartReplayKey,
    why: StructuredAgentSessionReplayRefusal
  ): FailedStart => {
    log(key, { decision: why })
    pending = undefined
    return { ...result, retry: false }
  }
  return {
    /** Logs how a replayed start ended, once, and a replay its unproven exit refused. */
    settled<T extends StructuredAgentSessionResumeOutcome | 'stopped'>(result: T): T {
      if (pending !== undefined) {
        log(pending.key, {
          outcome:
            result === 'stopped' || (!result.ok && result.aborted)
              ? 'stopped'
              : result.ok
                ? 'ready'
                : result.replayOnce !== undefined
                  ? 'sameAnswer'
                  : 'otherFailure'
        })
        pending = undefined
      }
      if (typeof result === 'object' && !result.ok && result.replayOnce !== undefined) {
        if (!result.retry && !result.aborted && !result.expired) {
          log(result.replayOnce, { decision: 'exitUnproven' })
        }
      }
      return result
    },
    /** A replay the ceiling stopped ends with the answer it was replaying; nothing else does. */
    refuse: (result: FailedStart, why: 'pastCeiling'): FailedStart | undefined =>
      pending !== undefined ? refuse(result, pending.key, why) : undefined,
    /** Spends the allowance and returns nothing when the start may replay; else how it ends. */
    admission(
      result: FailedStart,
      number: number,
      children: readonly StructuredAgentSessionStartFlightChild[]
    ): FailedStart | undefined {
      const key = result.replayOnce
      if (key === undefined) {
        return { ...result, retry: false }
      }
      const why: StructuredAgentSessionReplayRefusal | undefined =
        startedFor === undefined
          ? 'notSendStart'
          : spent.has(key)
            ? 'spent'
            : number === 4
              ? 'lastAttempt'
              : start.pastCeiling()
                ? 'pastCeiling'
                : undefined
      if (why) {
        return refuse(result, key, why)
      }
      spent.add(key)
      const launched = children.find((child) => child.generation === result.startKey)?.accountHome
      pending = { key, ...(launched ? { launched } : {}) }
      log(key, { decision: 'replay' })
      return undefined
    },
    /** At the reacquisition boundary, after the backoff and before the next attempt is timed: the
     *  replay goes ahead only on the account the answer came from, read within the start's
     *  remaining budget. A read still out when the budget runs out is ignored. Unreadable account
     *  evidence is no answer, so it never refuses a replay on its own. */
    async confirm(result: FailedStart): Promise<FailedStart | undefined> {
      if (pending === undefined) {
        return undefined
      }
      if (start.pastCeiling()) {
        return refuse(result, pending.key, 'pastCeiling')
      }
      const { launched } = pending
      const record = context.deps.store.getRecord(sessionId)
      const read = context.deps.launchAccountHome
      if (!launched || !record || !read) {
        return undefined
      }
      const current = await withinBudget(
        read(record, 'identity').catch(() => null),
        start.remainingMs(),
        start.signal
      )
      if (current === 'outOfBudget') {
        return refuse(result, pending.key, 'pastCeiling')
      }
      return current.value !== null && !agentSessionAccountHomesEqual(current.value, launched)
        ? refuse(result, pending.key, 'accountChanged')
        : undefined
    }
  }
}

/** `work`'s value, unless the budget runs out first; Stop rejects with its reason. Either way the
 *  timer and the abort listener are gone once it settles, and a late value is dropped. */
function withinBudget<T>(
  work: Promise<T>,
  budgetMs: number,
  signal: AbortSignal
): Promise<{ value: T } | 'outOfBudget'> {
  return new Promise((resolve, reject) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stopped)
    }
    const stopped = (): void => {
      done()
      reject(signal.reason)
    }
    const timer = setTimeout(
      () => {
        done()
        resolve('outOfBudget')
      },
      Math.max(0, budgetMs)
    )
    if (signal.aborted) {
      stopped()
      return
    }
    signal.addEventListener('abort', stopped, { once: true })
    work.then(
      (value) => {
        done()
        resolve({ value })
      },
      (error: unknown) => {
        done()
        reject(error)
      }
    )
  })
}
