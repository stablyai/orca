type AskableRead = { since: number; ask: () => void }

// Younger than this, an answer is still on its ordinary way.
const LATE_READ_MS = 4_000

const unanswered = new Set<AskableRead>()

/**
 * Sends a read that can be asked again while it waits. No ask is ever dropped: the first answer settles the read,
 * and it fails only once every ask has.
 */
export function askableRead<T>(send: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    let out = 0
    const read: AskableRead = {
      since: Date.now(),
      ask: () => {
        out += 1
        void send().then(
          (answer) => {
            unanswered.delete(read)
            resolve(answer)
          },
          (error: unknown) => {
            out -= 1
            if (out === 0) {
              unanswered.delete(read)
              reject(error)
            }
          }
        )
      }
    }
    read.ask()
    unanswered.add(read)
  })
}

/** This document's reads that should have been answered by now. */
export function lateReads(): readonly AskableRead[] {
  const before = Date.now() - LATE_READ_MS
  return [...unanswered].filter((read) => read.since <= before)
}
