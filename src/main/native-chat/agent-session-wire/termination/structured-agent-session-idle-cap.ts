// Bound idle agents of chats nobody has loaded: past the cap the least recently active are released early,
// through the sweep's own release, and resume on their next send.

import { DEFAULT_MAX_IDLE_NATIVE_CHAT_CHILDREN } from '../../../../shared/native-chat/settings/native-chat-idle-stop'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionIdleSweepDeps } from './structured-agent-session-idle-sweep'

type RunningChild = NonNullable<StructuredAgentSessionHostSession['child']>

export type StructuredAgentSessionIdleCapDeps = Pick<
  StructuredAgentSessionIdleSweepDeps,
  | 'sessions'
  | 'isDisposed'
  | 'deliveryActive'
  | 'childWorkOpen'
  | 'providerHoldsDispatch'
  | 'hasOpenDispatch'
  | 'openDispatches'
  | 'store'
  | 'logger'
  | 'maxIdleChildren'
> & {
  idleWindow: () => number | null
  loaded: (sessionId: string) => boolean
  release: (sessionId: string) => Promise<void>
}

export class StructuredAgentSessionIdleCap {
  /** Agents that declined a stop (busy, or unable to say), with the activity they declined at. Until they act
   *  again they don't count toward the cap and aren't asked again, so the next oldest goes instead. */
  private readonly declined = new WeakMap<RunningChild, number | undefined>()

  constructor(private readonly deps: StructuredAgentSessionIdleCapDeps) {}

  /** Release the oldest past the cap, until none is over it or every one over it declined. */
  async enforce(): Promise<void> {
    // A release that failed stays eligible for the next check but isn't retried in this one.
    const failed = new Set<RunningChild>()
    // One dispatch read per check, made only once a chat passes the in-memory gates.
    let owesDispatch: ((sessionId: string) => boolean) | undefined
    const hasOpenDispatch = (sessionId: string): boolean =>
      (owesDispatch ??= this.openDispatchReader())(sessionId)
    for (;;) {
      if (this.deps.isDisposed() || this.deps.idleWindow() === null) {
        return
      }
      const idle = this.idleUnloadedChildren(hasOpenDispatch)
      const over = idle
        .filter(({ child }) => !failed.has(child))
        .slice(0, Math.max(0, idle.length - this.max()))
      if (over.length === 0) {
        return
      }
      await Promise.all(
        over.map(async ({ sessionId, child }) => {
          try {
            await this.deps.release(sessionId)
          } catch (error) {
            failed.add(child)
            this.deps.logger.warn('an idle cap release failed', {
              scope: 'idle-sweep',
              sessionId,
              error
            })
            return
          }
          // Stamped as this release returns, so activity during another chat's release still counts.
          if (this.deps.sessions.get(sessionId)?.child === child) {
            this.declined.set(child, this.deps.sessions.lastActivityAt(sessionId))
          }
        })
      )
    }
  }

  /** One dispatch read for the pass when the host offers it. */
  private openDispatchReader(): (sessionId: string) => boolean {
    const owes = this.deps.openDispatches?.()
    if (!owes) {
      return this.deps.hasOpenDispatch
    }
    return (sessionId) => {
      const record = this.deps.store.getConversation(sessionId)
      return record !== null && owes(record)
    }
  }

  private max(): number {
    return this.deps.maxIdleChildren ?? DEFAULT_MAX_IDLE_NATIVE_CHAT_CHILDREN
  }

  /** Idle agents the cap may stop, least recently active first; in-memory checks run before the dispatch read. */
  private idleUnloadedChildren(
    hasOpenDispatch: (sessionId: string) => boolean
  ): { sessionId: string; child: RunningChild }[] {
    const ready: [string, RunningChild][] = []
    for (const [sessionId, { child }] of this.deps.sessions) {
      if (
        child &&
        child.phase !== 'starting' &&
        child.close === undefined &&
        !this.deps.loaded(sessionId) &&
        !(
          this.declined.has(child) &&
          this.declined.get(child) === this.deps.sessions.lastActivityAt(sessionId)
        )
      ) {
        ready.push([sessionId, child])
      }
    }
    if (ready.length <= this.max()) {
      return []
    }
    const idle: { sessionId: string; child: RunningChild; at: number }[] = []
    for (const [sessionId, child] of ready) {
      if (
        !this.deps.deliveryActive(sessionId) &&
        !this.deps.childWorkOpen(sessionId) &&
        !this.deps.providerHoldsDispatch(sessionId) &&
        !hasOpenDispatch(sessionId)
      ) {
        idle.push({ sessionId, child, at: this.deps.sessions.lastActivityAt(sessionId) ?? 0 })
      }
    }
    return idle.sort((a, b) => a.at - b.at)
  }
}
