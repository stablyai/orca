/** Deletes held behind an open script question. As it settles they restart one at a time, each with fresh reads. */
export function createDeleteLine<T>() {
  let waiting: T[] = []
  let starting = false
  return {
    add: (pressed: T) => waiting.push(pressed),
    putBack: (pressed: T) => waiting.unshift(pressed),
    clear: () => {
      waiting = []
    },
    /** Goes on until a start opens a question or finds one open. `start` ends when it is decided, not deleted. */
    startNext: async (isAsking: () => boolean, start: (pressed: T) => Promise<void>) => {
      if (starting) {
        return
      }
      starting = true
      try {
        while (!isAsking()) {
          const next = waiting.shift()
          if (next === undefined) {
            return
          }
          await start(next)
        }
      } finally {
        starting = false
      }
    }
  }
}
