// Bound idle agents of chats nobody has loaded: past the cap the least recently active are released early,
// through the sweep's own release, and resume on their next send.

import { DEFAULT_MAX_IDLE_NATIVE_CHAT_CHILDREN } from '../../../../shared/native-chat/settings/native-chat-idle-stop'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionIdleSweepDeps } from './structured-agent-session-idle-sweep'

type RunningChild = NonNullable<StructuredAgentSessionHostSession['child']>

const IDLE_CAP_CHECK_DEBOUNCE_MS = 5_000

export type StructuredAgentSessionIdleCapDeps = Pick<
  StructuredAgentSessionIdleSweepDeps,
  | 'sessions'
  | 'isDisposed'
  | 'deliveryActive'
  | 'childWorkOpen'
  | 'providerHoldsDispatch'
  | 'hasOpenDispatch'
  | 'logger'
  | 'maxIdleChildren'
> & {
  idleWindow: () => number | null
  loaded: (sessionId: string) => boolean
  release: (sessionId: string) => Promise<void>
  /** Runs the check unless a sweep is running; the sweep enforces the cap itself when it ends. */
  exclusive: (task: () => Promise<void>) => Promise<void>
}

export class StructuredAgentSessionIdleCap {
  private timer: ReturnType<typeof setTimeout> | null = null
  private stopObservingWork: (() => void) | null = null
  /** Agents that declined a stop (busy, or unable to say), with the activity they declined at. Until they act
   *  again they don't count toward the cap and aren't asked again, so the next oldest goes instead. */
  private readonly declined = new WeakMap<RunningChild, number | undefined>()

  constructor(private readonly deps: StructuredAgentSessionIdleCapDeps) {}

  start(): void {
    this.stopObservingWork ??=
      this.deps.sessions.observeWorkChanged?.(() => this.schedule()) ?? null
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.stopObservingWork?.()
    this.stopObservingWork = null
  }

  /** Release the oldest past the cap, until none is over it or every one over it declined. */
  async enforce(): Promise<void> {
    try {
      for (;;) {
        if (this.deps.isDisposed() || this.deps.idleWindow() === null) {
          return
        }
        const idle = this.idleUnloadedChildren()
        const over = idle.slice(0, Math.max(0, idle.length - this.max()))
        if (over.length === 0) {
          return
        }
        await Promise.allSettled(over.map(({ sessionId }) => this.deps.release(sessionId)))
        for (const { sessionId, child } of over) {
          if (this.deps.sessions.get(sessionId)?.child === child) {
            this.declined.set(child, this.deps.sessions.lastActivityAt(sessionId))
          }
        }
      }
    } catch (error) {
      this.deps.logger.warn('enforcing the idle agent cap failed', { scope: 'idle-sweep', error })
    }
  }

  /** Between sweeps a burst of new chats meets the cap within seconds. Arming is O(1), and the check reads
   *  memory first and skips declined agents, so a streaming chat costs at most one walk per debounce. */
  private schedule(): void {
    if (
      this.timer ||
      !this.stopObservingWork ||
      this.deps.sessions.size <= this.max() ||
      this.deps.idleWindow() === null
    ) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      void this.deps.exclusive(() => this.enforce())
    }, IDLE_CAP_CHECK_DEBOUNCE_MS)
    this.timer.unref?.()
  }

  private max(): number {
    return this.deps.maxIdleChildren ?? DEFAULT_MAX_IDLE_NATIVE_CHAT_CHILDREN
  }

  /** Idle agents the cap may stop, least recently active first; in-memory checks run before the dispatch read. */
  private idleUnloadedChildren(): { sessionId: string; child: RunningChild }[] {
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
        !this.deps.hasOpenDispatch(sessionId)
      ) {
        idle.push({ sessionId, child, at: this.deps.sessions.lastActivityAt(sessionId) ?? 0 })
      }
    }
    return idle.sort((a, b) => a.at - b.at)
  }
}
