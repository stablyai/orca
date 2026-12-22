import { EngineError, type EngineContext } from '../contracts'
import type { ClaimedRun } from './claimed-run'
import type { Outage } from './through-outage'

/** Keeps the run's claim alive, and writes only while it is ours. */
export function holdClaim(
  context: EngineContext,
  { actor, claim }: ClaimedRun,
  online: Outage,
  isLost: () => boolean,
  loseClaim: () => Promise<void>
) {
  // After a long outage the lease has run out, but it stays ours until someone else claims.
  const hold = () =>
    context.claims.renew(actor, claim).then(
      () => {},
      async (error: unknown) => {
        if (!(error instanceof EngineError && error.code === 'claim-lost')) {
          throw error
        }
        await loseClaim()
      }
    )
  // Offline under central sync the claim cannot be reached, yet the local write must go on.
  const holdIfReachable = () =>
    hold().catch((error: unknown) => {
      if (!(error instanceof EngineError && error.code === 'offline')) {
        throw error
      }
    })
  return {
    renewClaim: () => hold().catch(() => {}),
    /** Writes under a claim taken back first, in case recovery released it during an outage. */
    held: <T>(write: () => Promise<T>): Promise<T | false> =>
      online(async () => {
        await holdIfReachable()
        const written = isLost() ? false : await write()
        if (written !== false || isLost()) {
          return written
        }
        await holdIfReachable()
        return isLost() ? false : write()
      })
  }
}
