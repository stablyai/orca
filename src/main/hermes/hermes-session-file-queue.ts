// Every write, withdrawal and cleanup of one Hermes session file runs in this process, one at a
// time, so none of them takes the file from another.
import { resolve } from 'node:path'

const turns = new Map<string, Promise<void>>()

const queueKey = (file: string): string =>
  process.platform === 'win32' ? resolve(file).toLowerCase() : resolve(file)

export function inSessionFileTurn(file: string, run: () => Promise<void>): Promise<void> {
  const key = queueKey(file)
  const next = (turns.get(key) ?? Promise.resolve()).then(run)
  const settled = next.catch(() => undefined)
  turns.set(key, settled)
  void settled.then(() => {
    if (turns.get(key) === settled) {
      turns.delete(key)
    }
  })
  return next
}
