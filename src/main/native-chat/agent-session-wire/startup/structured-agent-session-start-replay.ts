import { replayAccountIdentityCurrent } from './structured-agent-session-replay-identity'
import { pinSendReplayAccount, sendReplayAccount } from './structured-agent-session-send-account'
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

/** A replay admitted and not yet settled: its key, the answer it replays and the account home
 *  that answer came from. */
type PendingReplay = {
  key: AgentSessionStartReplayKey
  answer: FailedStart
  launched?: AgentSessionAccountHome
}

/** One start's single-use replay allowances. Only a send's start spends one; any other start, a
 *  spent key, the ceiling, another account, the last attempt or an exit not proven ends with the
 *  verdict's own words, as a final answer. Each decision and the replay's outcome are logged by
 *  closed name only: never the account, its folder, a credential or the agent's text. */
export function structuredAgentSessionStartReplay(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  startedFor: string | undefined,
  start: { signal: AbortSignal; pastCeiling: () => boolean; remainingMs: () => number }
) {
  const accountFence = () => {
    const journal = context.sessions.get(sessionId)?.journal
    return journal && startedFor ? sendReplayAccount(journal, startedFor) : undefined
  }
  const spent = new Set<AgentSessionStartReplayKey>()
  let pending: PendingReplay | undefined
  const log = (
    replay: AgentSessionStartReplayKey,
    fields: { decision: StructuredAgentSessionReplayRefusal | 'replay' } | { outcome: string },
    noSpawnReason = pending?.answer.replayReason
  ): void =>
    context.deps.logger.warn('a start answered that it may run once more', {
      scope: 'start-replay',
      sessionId,
      replay,
      ...(noSpawnReason ? { noSpawnReason } : {}),
      ...fields
    })
  /** The start ends with the verdict it would have replayed, as a final answer: its key is spent,
   *  so nothing after reads it as a replay still open. */
  const refuse = (
    result: FailedStart,
    key: AgentSessionStartReplayKey,
    why: StructuredAgentSessionReplayRefusal
  ): FailedStart => {
    log(key, { decision: why }, result.replayReason)
    pending = undefined
    const { replayOnce: _spent, ...answer } = result
    return { ...answer, retry: false }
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
      if (
        typeof result === 'object' &&
        !result.ok &&
        result.replayOnce !== undefined &&
        !result.retry &&
        !result.aborted &&
        !result.expired
      ) {
        log(result.replayOnce, { decision: 'exitUnproven' }, result.replayReason)
      }
      return result
    },
    /** The account home the pending replay's launch must resolve to, when its answer told one. */
    accountFence: (): AgentSessionAccountHome | undefined => accountFence() ?? pending?.launched,
    /** A replay whose launch resolved to another account ends with the answer it was replaying. */
    fenced(result: StructuredAgentSessionResumeOutcome): StructuredAgentSessionResumeOutcome {
      return pending !== undefined && !result.ok && result.accountFenced
        ? refuse(pending.answer, pending.key, 'accountChanged')
        : result
    },
    /** A replay the ceiling stopped ends with the answer it was replaying; nothing else does. */
    refuse: (result: FailedStart, why: 'pastCeiling'): FailedStart | undefined =>
      pending !== undefined ? refuse(result, pending.key, why) : undefined,
    /** Spends the allowance and returns nothing when the start may replay; else how it ends. */
    async admission(
      result: FailedStart,
      number: number,
      children: readonly StructuredAgentSessionStartFlightChild[]
    ): Promise<FailedStart | undefined> {
      const key = result.replayOnce
      if (key === undefined) {
        return { ...result, retry: false }
      }
      const why: StructuredAgentSessionReplayRefusal | undefined =
        startedFor === undefined
          ? 'notSendStart'
          : spent.has(key) || (key === 'codex-relay-no-spawn' && accountFence())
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
      let launched =
        result.replayAccount ??
        children.find((child) => child.generation === result.startKey)?.accountHome
      if (key === 'codex-relay-no-spawn') {
        const session = context.sessions.get(sessionId)
        if (!launched || !session) {
          return refuse(result, key, 'accountChanged')
        }
        const identity = await withinBudget(
          replayAccountIdentityCurrent(launched, true),
          start.remainingMs,
          start.signal
        )
        if (identity === 'outOfBudget') {
          return refuse(result, key, 'pastCeiling')
        }
        if (!identity.value || context.sessions.get(sessionId) !== session) {
          return refuse(result, key, 'accountChanged')
        }
        launched = pinSendReplayAccount(context, sessionId, startedFor!, launched)
      }
      pending = { key, answer: result, ...(launched ? { launched } : {}) }
      log(key, { decision: 'replay' })
      return undefined
    },
    /** At the reacquisition boundary, after the backoff and before the next attempt is timed: the
     *  replay goes ahead only on the account the answer came from, read within the start's
     *  remaining budget on its awake clock. A read still out when the budget runs out is ignored.
     *  Unreadable account evidence is no answer, so it never refuses a replay on its own; the
     *  launch itself is fenced to that account (`accountFence`). */
    async confirm(result: FailedStart): Promise<FailedStart | undefined> {
      const pinned = accountFence()
      const replay =
        pending ?? (pinned ? { key: 'codex-relay-no-spawn' as const, launched: pinned } : undefined)
      if (replay === undefined) {
        return undefined
      }
      if (start.pastCeiling()) {
        return refuse(result, replay.key, 'pastCeiling')
      }
      const { launched } = replay
      if (launched) {
        const identity = await withinBudget(
          replayAccountIdentityCurrent(launched),
          start.remainingMs,
          start.signal
        )
        if (identity === 'outOfBudget') {
          return refuse(result, replay.key, 'pastCeiling')
        }
        if (!identity.value) {
          return refuse(result, replay.key, 'accountChanged')
        }
      }
      const record = context.deps.store.getRecord(sessionId)
      const read = context.deps.launchAccountHome
      if (!launched || !record || !read) {
        return undefined
      }
      const current = await withinBudget(
        read(record, 'identity').catch(() => null),
        start.remainingMs,
        start.signal
      )
      if (current === 'outOfBudget') {
        return refuse(result, replay.key, 'pastCeiling')
      }
      if (current.value !== null && !agentSessionAccountHomesEqual(current.value, launched)) {
        return refuse(result, replay.key, 'accountChanged')
      }
      const stillCurrent = await withinBudget(
        replayAccountIdentityCurrent(launched),
        start.remainingMs,
        start.signal
      )
      if (stillCurrent === 'outOfBudget') {
        return refuse(result, replay.key, 'pastCeiling')
      }
      return !stillCurrent.value ? refuse(result, replay.key, 'accountChanged') : undefined
    }
  }
}

/** `work`'s value, unless the budget runs out first; Stop rejects with its reason. `remainingMs`
 *  is reread whenever the timer fires, so a timer that fired early, or a process suspended
 *  meanwhile, waits out what is truly left instead of ending the budget. Either way the timer and
 *  the abort listener are gone once it settles, and a late value is dropped. */
export function withinBudget<T>(
  work: Promise<T>,
  remainingMs: () => number,
  signal: AbortSignal
): Promise<{ value: T } | 'outOfBudget'> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stopped)
    }
    const stopped = (): void => {
      done()
      reject(signal.reason)
    }
    const arm = (): void => {
      const left = remainingMs()
      if (left <= 0) {
        done()
        resolve('outOfBudget')
        return
      }
      timer = setTimeout(arm, left)
    }
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    signal.addEventListener('abort', stopped, { once: true })
    work.then(
      (value) => {
        done()
        // A timer the event loop held past the budget may not have fired yet: an answer with no
        // awake budget left is as late as one that came after it.
        resolve(remainingMs() > 0 ? { value } : 'outOfBudget')
      },
      (error: unknown) => {
        done()
        reject(error)
      }
    )
    arm()
  })
}
