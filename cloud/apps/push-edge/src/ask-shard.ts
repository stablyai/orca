export type ShardPatience = { totalMs: number; attemptMs: number; pauseMs: number }
// A restart takes about a second. Hosts stop waiting after 15.
const PATIENCE: ShardPatience = { totalMs: 8000, attemptMs: 4000, pauseMs: 300 }

const wait = async (ms: number): Promise<'late'> => {
  await new Promise((resolve) => setTimeout(resolve, ms))
  return 'late'
}

// Asks until the shard answers, or null once it has failed for longer than a restart takes. Only for
// calls that are safe to repeat: one that failed or hung may still have been carried out.
export async function askShard<T extends object>(
  call: () => Promise<T>,
  onFailure: (error: unknown) => void,
  { totalMs, attemptMs, pauseMs }: ShardPatience = PATIENCE
): Promise<T | null> {
  const giveUpAt = Date.now() + totalMs
  for (;;) {
    try {
      const answer = await Promise.race([call(), wait(Math.min(attemptMs, giveUpAt - Date.now()))])
      if (answer !== 'late') {
        return answer
      }
      onFailure(new Error('shard_timeout'))
    } catch (error) {
      onFailure(error)
      // Cloudflare asks not to repeat these: the object already has more than it can take.
      if ((error as { overloaded?: boolean }).overloaded) {
        return null
      }
    }
    if (Date.now() + pauseMs >= giveUpAt) {
      return null
    }
    await wait(pauseMs)
  }
}
