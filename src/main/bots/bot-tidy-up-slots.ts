// The few tidy-ups that run at once across bots; the rest wait their turn, Tidy now first.
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { awakeClock, type BackgroundRunPower } from './bot-background-run'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'

/** A host shutting down, desktop or headless, starts no tidy-up session: teardown already ran. */
export function refuseWhileHostShutsDown(): void {
  if (isHostShuttingDown()) {
    throw new Error('the host is shutting down')
  }
}

/** Tidy-ups running at once across bots. */
export const TIDY_UP_CONCURRENCY = 2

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
    if (this.held.delete(botId)) {
      this.changed(botId)
    }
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
      // Admitted once the host is shutting down, desktop or headless: the slot goes back and the
      // run stops, so no run sets up a chat session the teardown already stopped.
      if (isHostShuttingDown()) {
        release()
        refuseWhileHostShutsDown()
      }
      return release
    } finally {
      this.queued.delete(botId)
    }
  }
}

/** The reads a run makes once it holds its slot, cut off past their awake-time limit: a read that
 *  never settles ends its run, which then frees the slot, instead of holding it for good. */
export class TidyUpReads {
  private readonly aborted = new AbortController()
  private expired = false
  private finish = (): void => {}

  constructor(
    power: Pick<BackgroundRunPower, 'awakeNow'>,
    ms: number,
    reason = 'tidy-up reads ran past their limit'
  ) {
    const ended = new Promise<void>((resolve) => (this.finish = resolve))
    void awakeClock(power)
      .limit(ended, ms)
      .then((result) => {
        if (result === 'timed_out') {
          this.expired = true
          this.aborted.abort(new Error(reason))
        }
      })
  }

  get signal(): AbortSignal {
    return this.aborted.signal
  }

  /** Cancels the reads immediately without marking them as timed out. */
  abort(reason = 'tidy-up cancelled'): void {
    if (!this.aborted.signal.aborted) {
      this.aborted.abort(new Error(reason))
    }
    this.finish()
  }

  /** `promise`, or a rejection once the limit passes; the read itself is left to settle alone. */
  read<T>(promise: Promise<T>): Promise<T> {
    const { signal } = this
    if (signal.aborted) {
      return Promise.reject(signal.reason)
    }
    return new Promise<T>((resolve, reject) => {
      const cutOff = (): void => reject(signal.reason)
      signal.addEventListener('abort', cutOff, { once: true })
      promise.then(
        (value) => (signal.removeEventListener('abort', cutOff), resolve(value)),
        (error: unknown) => (signal.removeEventListener('abort', cutOff), reject(error))
      )
    })
  }

  timedOut(): boolean {
    return this.expired
  }

  /** The reads are done: the limit stops watching. */
  end(): void {
    this.finish()
  }
}
