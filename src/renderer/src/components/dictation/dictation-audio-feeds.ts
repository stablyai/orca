/** One recording's frames still on their way to the speech host, so "Send when dictation ends" can wait for a late loss. */
export type DictationAudioFeeds = {
  /** `feed` must include its own loss handling, which then runs before `settled` resolves. */
  track: (feed: Promise<unknown>) => void
  /** True once every frame tracked so far has settled; false if one is still out after `timeoutMs`. */
  settled: (timeoutMs: number) => Promise<boolean>
}

export function createDictationAudioFeeds(): DictationAudioFeeds {
  const pending = new Set<Promise<void>>()
  return {
    track: (feed) => {
      const done: Promise<void> = feed.then(
        () => {
          pending.delete(done)
        },
        () => {
          pending.delete(done)
        }
      )
      pending.add(done)
    },
    settled: (timeoutMs) => {
      if (pending.size === 0) {
        return Promise.resolve(true)
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const timedOut = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs)
      })
      const allDone = Promise.all(pending).then(() => true)
      return Promise.race([allDone, timedOut]).finally(() => clearTimeout(timer))
    }
  }
}
