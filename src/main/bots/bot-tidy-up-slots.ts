// The few tidy-ups that run at once across bots; the rest wait their turn, Tidy now first.
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { TIDY_UP_RUN_LIMIT_MS } from './bot-memory-tidy-up'

/** Tidy-ups running at once across bots. */
export const TIDY_UP_CONCURRENCY = 2
/** Past its limit, how long a run's stop may hold its slot before the next run takes it. */
const TIDY_UP_SLOT_GRACE_MS = 2 * 60 * 1000

/** A run's claim on a slot; `now` is a Tidy now, which goes ahead of scheduled runs. */
export type TidyUpTurn = { now: boolean }

export class BotTidyUpSlots {
  private readonly semaphore = new PrioritySemaphore(TIDY_UP_CONCURRENCY)
  private readonly queued = new Map<string, TidyUpTurn>()

  /** The bot's run waits for a slot. */
  waiting(botId: string): boolean {
    return this.queued.has(botId)
  }

  /** The bot's waiting run becomes a Tidy now and goes next. */
  promote(botId: string): void {
    const turn = this.queued.get(botId)
    if (turn) {
      turn.now = true
    }
  }

  /** Waits for a slot; its release is safe to call more than once. A turn that never stops holds
   *  its own bot, never every other bot's tidy-up: the slot frees itself past the run's limit. */
  async take(botId: string, turn: TidyUpTurn): Promise<() => void> {
    this.queued.set(botId, turn)
    const release = await this.semaphore.acquire(() => (turn.now ? 0 : 1))
    this.queued.delete(botId)
    const timer = setTimeout(release, TIDY_UP_RUN_LIMIT_MS + TIDY_UP_SLOT_GRACE_MS)
    timer.unref?.()
    return () => {
      clearTimeout(timer)
      release()
    }
  }
}
