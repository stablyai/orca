// Retires a confirmed-idle provider child via stopAgent while keeping the open journal and subscribers.

import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionHostSession as Session } from '../host/structured-agent-session-host-types'
import {
  structuredAgentSessionChildHasOpenWork,
  type StructuredAgentSessionChildWorkReads,
  type StructuredAgentSessionIdleSweepDeps
} from './structured-agent-session-idle-sweep'

export async function retireIdleStructuredAgentSessionChild(
  deps: StructuredAgentSessionIdleSweepDeps,
  owesWork: (s: Session) => Promise<boolean>,
  workReads: () => Omit<StructuredAgentSessionChildWorkReads, 'currentWork'>,
  snapshotAfterDrain: (s: Session, c: NonNullable<Session['child']>) => Promise<() => boolean>,
  sessionId: string,
  canRetire: () => boolean,
  signal?: AbortSignal
): Promise<boolean> {
  const ok = () => !deps.isDisposed() && !signal?.aborted && canRetire()
  const busy = async (s: Session) => deps.childWorkOpen(sessionId) || (await owesWork(s))
  const unconfirmed = ok()
    ? await deps.serialize(sessionId, async () => {
        const s = deps.sessions.get(sessionId)
        const c = s?.child
        const live = () => ok() && Boolean(s && c?.phase === 'ready' && !c.close && s.child === c)
        return live() && !(await busy(s!)) && live() ? c! : null
      })
    : null
  if (!unconfirmed || !ok()) {
    return false
  }
  const pending = deps.confirmIdle(sessionId)
  const answer = pending
    ? await (signal ? waitForPromiseWithSignal(pending, signal) : pending).catch(
        (error: unknown) => {
          if (!signal?.aborted) {
            deps.logger.warn('confirming idle child before external history sync failed', {
              scope: 'open-at-rest-history-reconcile',
              sessionId,
              error
            })
          }
          return 'unknown' as const
        }
      )
    : 'idle'
  if (answer !== 'idle' || !ok()) {
    if (answer === 'busy' && !deps.isDisposed()) {
      await deps.serialize(sessionId, async () => {
        if (deps.sessions.get(sessionId)?.child === unconfirmed) {
          deps.sessions.touch(sessionId)
        }
      })
    }
    return false
  }
  return deps.serialize(sessionId, async () => {
    const s = deps.sessions.get(sessionId)
    const unchanged =
      ok() && s?.child === unconfirmed && !unconfirmed.close
        ? await snapshotAfterDrain(s, unconfirmed)
        : null
    if (!s || !unchanged || !ok() || !unchanged() || (await busy(s)) || !ok() || !unchanged()) {
      return false
    }
    const reads = workReads()
    await deps.stopAgent(
      sessionId,
      () =>
        ok() &&
        unchanged() &&
        !deps.deliveryActive(sessionId) &&
        !structuredAgentSessionChildHasOpenWork(reads, null)
    )
    return !deps.isDisposed() && deps.sessions.get(sessionId) === s && s.child === null
  })
}
