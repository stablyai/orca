import { AgentSessionJournalError } from '../../agent-session-journal/writing/journal-write-guards'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitContinueSendCut as Cut } from './structured-agent-session-usage-limit-send'

/** Sessions a host may be resuming at once: the cap a fleet waits behind, held until each resumed
 *  turn has finished (not merely begun). A handful resumes in one pass; a large fleet starts across
 *  later passes instead of all at once. */
export const USAGE_LIMIT_CONTINUE_MAX_RESUMING = 2

/** Longest a resume slot is held when its turn never reports an end (or the chat closes without
 *  one), so a stuck turn cannot stall the fleet. Long enough to cover a normal resumed turn, short
 *  enough to bound the delay for a pathological one. */
export const USAGE_LIMIT_CONTINUE_MAX_RESUME_HOLD_MS = 15 * 60_000

/** `fence` is undefined for an unconfirmed send: its turn end cannot be told, so only the hold
 *  expiry or a closed journal releases it. */
type Held = { at: number; fence: number | undefined }

/** The set of chats whose resumed turn is still running, bounded so a reset that frees many chats
 *  does not start their agents all at once. */
export class UsageLimitResumeSlots {
  private readonly held = new Map<string, Held>()

  get size(): number {
    return this.held.size
  }

  has(id: string): boolean {
    return this.held.has(id)
  }

  retain(shown: ReadonlySet<string>): void {
    for (const id of this.held.keys()) {
      if (!shown.has(id)) {
        this.held.delete(id)
      }
    }
  }

  clear(): void {
    this.held.clear()
  }

  /** Admits at most the cap of the oldest due chats; a slot is held until its resumed turn has
   *  actually finished (not merely begun), so a fleet's running agents stay bounded. Reads host
   *  memory before each admission so a pass never starts a resume into critical pressure. */
  async admit(
    deps: UsageLimitContinueDeps,
    due: { id: string; cut: Cut }[],
    send: (id: string, cut: Cut) => Promise<number | 'unconfirmed' | undefined>
  ): Promise<void> {
    await this.release(deps, deps.now())
    const pending = due.filter(({ id }) => !this.held.has(id))
    const room = USAGE_LIMIT_CONTINUE_MAX_RESUMING - this.held.size
    for (const next of pending.slice(0, room)) {
      if (deps.memoryLevel?.() === 'critical') {
        noteDeferred(deps.host.logger, 'memory-pressure')
        return
      }
      const fence = await send(next.id, next.cut)
      if (fence !== undefined) {
        this.held.set(next.id, {
          at: deps.now(),
          fence: fence === 'unconfirmed' ? undefined : fence
        })
      }
    }
    if (pending.length > room) {
      noteDeferred(deps.host.logger, 'resume-cap')
    }
  }

  /** Releases a resume slot once its resumed turn has finished, its max hold time has passed, or
   *  its journal closed. A transient reader failure keeps the slot so a worker error cannot admit a
   *  third turn while the resumed one is still open. */
  private async release(deps: UsageLimitContinueDeps, now: number): Promise<void> {
    for (const [id, held] of this.held) {
      if (now - held.at >= USAGE_LIMIT_CONTINUE_MAX_RESUME_HOLD_MS) {
        this.held.delete(id)
        continue
      }
      let ended = false
      try {
        ended = !(await deps.agentHasOpenWork?.(id, held.fence))
      } catch (error) {
        ended = error instanceof AgentSessionJournalError && error.code === 'journal_closed'
      }
      if (ended) {
        this.held.delete(id)
      }
    }
  }
}

/** Report why sessions stay parked: the in-flight cap, or host memory pressure. */
function noteDeferred(
  logger: StructuredAgentSessionLogger,
  reason: 'resume-cap' | 'memory-pressure'
): void {
  logger.warn('usage-limit deferred', { scope: 'usage-limit-continue', reason })
}
