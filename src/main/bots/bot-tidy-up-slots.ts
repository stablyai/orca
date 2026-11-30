// The few tidy-ups that run at once across bots; the rest wait their turn, Tidy now first.
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { TIDY_UP_RUN_LIMIT_MS } from './bot-memory-tidy-up'
import type { BackgroundRunWatch } from './bot-background-run'
import { tidyUpsStoppedForQuit } from './bot-tidy-up-quit'

/** Tidy-ups running at once across bots. */
export const TIDY_UP_CONCURRENCY = 2
/** Past its limit, how long a run's stop may hold its slot before the next run takes it. */
const TIDY_UP_SLOT_GRACE_MS = 2 * 60 * 1000

/** A run's claim on a slot; `now` is a Tidy now, which goes ahead of scheduled runs. */
export type TidyUpTurn = { now: boolean }

export class BotTidyUpSlots {
  private readonly semaphore = new PrioritySemaphore(TIDY_UP_CONCURRENCY)
  private readonly queued = new Map<string, TidyUpTurn>()
  /** Bots with a tidy-up under way in this process, waiting for a slot included. */
  private readonly held = new Set<string>()

  /** `changed`: the bot's Tidy now began waiting or its run ended, so its view reads again. */
  constructor(private readonly changed: (botId: string) => void) {}

  /** One run of the bot's at a time: held from before anything is awaited until it ends. */
  hold(botId: string): void {
    this.held.add(botId)
  }

  drop(botId: string): void {
    this.held.delete(botId)
    this.changed(botId)
  }

  holds(botId: string): boolean {
    return this.held.has(botId)
  }

  /** The bot's run waits for a slot. */
  waiting(botId: string): boolean {
    return this.queued.has(botId)
  }

  /** A Tidy now waits for its slot: shown as running, since it was asked for and goes next. A
   *  nightly run waiting is not, so its Tidy now stays there to move it ahead. */
  waitingNow(botId: string): boolean {
    return this.queued.get(botId)?.now === true
  }

  /** The bot's waiting run becomes a Tidy now and goes next. */
  promote(botId: string): void {
    const turn = this.queued.get(botId)
    if (turn) {
      turn.now = true
      this.changed(botId)
    }
  }

  /** Waits for a slot; its release is safe to call more than once. */
  async take(botId: string, turn: TidyUpTurn): Promise<() => void> {
    this.queued.set(botId, turn)
    if (turn.now) {
      this.changed(botId)
    }
    try {
      const release = await this.semaphore.acquire(() => (turn.now ? 0 : 1))
      // Admitted during quit: the slot goes back and the run stops.
      if (tidyUpsStoppedForQuit()) {
        release()
        throw new Error('tidy-ups stopped for quit')
      }
      return release
    } finally {
      this.queued.delete(botId)
    }
  }
}

/** A turn or read that never settles holds its own bot, never every other bot's tidy-up: the
 *  slot frees itself once the run has been awake past its limit and a grace, on the clock its
 *  limit uses, so time asleep never frees it early. Returns the release for the run's end. */
export function freeSlotPastLimit(
  watch: Pick<BackgroundRunWatch, 'limit'>,
  release: () => void
): () => void {
  let over = (): void => {}
  const ended = new Promise<void>((resolve) => (over = resolve))
  void watch.limit(ended, TIDY_UP_RUN_LIMIT_MS + TIDY_UP_SLOT_GRACE_MS).then((result) => {
    if (result === 'timed_out') {
      release()
    }
  })
  return () => {
    over()
    release()
  }
}
