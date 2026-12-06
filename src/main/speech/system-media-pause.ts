import { systemMediaPlayersFor, type SystemMediaPlayers } from './system-media-players'

/** Holds what dictation paused until it is resumed. */
export function createSystemMediaPause(players: SystemMediaPlayers | null) {
  let paused: readonly string[] = []
  let queue: Promise<unknown> = Promise.resolve()
  // One at a time: a resume sent while its pause runs must wait to learn what that pause stopped.
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = queue.then(operation)
    queue = next.catch(() => undefined)
    return next
  }
  return {
    /** True only when this call paused something. A pause still held stays held: pausing again would find nothing playing and forget it. */
    pause: (): Promise<boolean> =>
      serialize(async () => {
        if (!players || paused.length > 0) {
          return false
        }
        paused = await players.pausePlaying()
        return paused.length > 0
      }),
    resume: (): Promise<void> =>
      serialize(async () => {
        const resuming = paused
        paused = []
        if (players && resuming.length > 0) {
          await players.resume(resuming)
        }
      })
  }
}

const systemMediaPause = createSystemMediaPause(systemMediaPlayersFor(process.platform))
export const pauseSystemMedia = systemMediaPause.pause
export const resumeSystemMedia = systemMediaPause.resume
