// A verdict an adapter allows to run again only once: a send's start spends its allowance at most
// once, and every start that does not replay it ends with the verdict's own words.

import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { agentSessionAccountHomesEqual } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-agent-start'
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

/** One start's single-use replay allowances. Only a send's start spends one; any other start, a
 *  spent key, the ceiling, another account, the last attempt or an exit not proven ends with the
 *  verdict's own words, as a final answer. Each decision and the replay's outcome are logged by
 *  closed name only: never the account, its folder, a credential or the agent's text. */
export function structuredAgentSessionStartReplay(
  context: Pick<StructuredAgentSessionAttachContext, 'deps'>,
  sessionId: string,
  startedFor: string | undefined,
  start: { signal: AbortSignal; pastCeiling: () => boolean }
) {
  const spent = new Set<string>()
  let pending: string | undefined
  const log = (replay: string, fields: { decision: string } | { outcome: string }): void =>
    context.deps.logger.warn('a start answered that it may run once more', {
      scope: 'start-replay',
      sessionId,
      replay,
      ...fields
    })
  /** The start ends with the verdict it would have replayed, as a final answer. */
  const refuse = (result: FailedStart, why: StructuredAgentSessionReplayRefusal): FailedStart => {
    log(result.replayOnce ?? 'none', { decision: why })
    pending = undefined
    return { ...result, retry: false }
  }
  return {
    /** Logs how a replayed start ended, once, and a replay its unproven exit refused. */
    settled<T extends StructuredAgentSessionResumeOutcome | 'stopped'>(result: T): T {
      if (pending !== undefined) {
        log(pending, {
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
      pending !== undefined && result.replayOnce !== undefined ? refuse(result, why) : undefined,
    /** Spends the allowance and returns nothing when the start may replay; else how it ends. */
    async admission(
      result: FailedStart,
      number: number,
      children: readonly StructuredAgentSessionStartFlightChild[]
    ): Promise<FailedStart | undefined> {
      const key = result.replayOnce
      const why: StructuredAgentSessionReplayRefusal | undefined =
        key === undefined || startedFor === undefined
          ? 'notSendStart'
          : spent.has(key)
            ? 'spent'
            : number === 4
              ? 'lastAttempt'
              : start.pastCeiling()
                ? 'pastCeiling'
                : (await waitForPromiseWithSignal(
                      launchedOnOtherAccount(context, sessionId, children, result.startKey),
                      start.signal
                    ))
                  ? 'accountChanged'
                  : undefined
      if (why || key === undefined) {
        return refuse(result, why ?? 'notSendStart')
      }
      spent.add(key)
      pending = key
      log(key, { decision: 'replay' })
      return undefined
    }
  }
}

/** The failed child launched under another account than a start would choose now. Unreadable
 *  evidence is no answer, so it never refuses a replay on its own. */
async function launchedOnOtherAccount(
  context: Pick<StructuredAgentSessionAttachContext, 'deps'>,
  sessionId: string,
  children: readonly StructuredAgentSessionStartFlightChild[],
  generation: string | null | undefined
): Promise<boolean> {
  const launched = children.find((child) => child.generation === generation)?.accountHome
  const record = context.deps.store.getRecord(sessionId)
  if (!launched || !record || !context.deps.launchAccountHome) {
    return false
  }
  const current = await context.deps.launchAccountHome(record, 'identity').catch(() => null)
  return current !== null && !agentSessionAccountHomesEqual(current, launched)
}
