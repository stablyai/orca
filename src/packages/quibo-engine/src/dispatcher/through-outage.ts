import { EngineError } from '../contracts'

export type Outage = <T>(work: () => Promise<T>) => Promise<T>

/** Retries while the database is unreachable, so only pass work that is safe to repeat. */
export function throughOutage(pollMs: number, givingUp: () => boolean): Outage {
  return async (work) => {
    for (;;) {
      try {
        return await work()
      } catch (error) {
        if (!(error instanceof EngineError && error.code === 'offline') || givingUp()) {
          throw error
        }
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
  }
}
