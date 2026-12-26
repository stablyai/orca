import { setImmediate as yieldToEventLoop } from 'node:timers/promises'

const FILES_PER_TURN = 5_000

/** Visits the files of a renamed dependency folder, easily 50,000, without blocking the main process. */
export async function forEachFile<T>(files: Iterable<T>, visit: (file: T) => void): Promise<void> {
  let visited = 0
  for (const file of files) {
    visit(file)
    if (++visited % FILES_PER_TURN === 0) {
      await yieldToEventLoop()
    }
  }
}
