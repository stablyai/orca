import { basename, dirname, join, resolve } from 'node:path'
import { withFileTransactionLock } from '../filesystem/file-transaction-lock'
import { assertBotHomePathNotMoving } from './bot-home-move-journal'
import { botToolCredentialsPath } from './bot-tool-credentials'

// One queue per folder for every write: the tools file and its credentials, sign-ins, refreshes and
// removals. A writer that waits on the network does so outside it and checks a revision inside it.
const queues = new Map<string, Promise<unknown>>()

/** Runs `work` after every earlier transaction on this folder's credentials has settled. */
export function botToolCredentialsTransaction<T>(folder: string, work: () => Promise<T> | T) {
  return credentialsTransaction(folder, work)
}

function credentialsTransaction<T>(folder: string, work: () => Promise<T> | T, moving = false) {
  const key = resolve(folder)
  const credentials = botToolCredentialsPath(key)
  // The lock helper manages its directory permissions. Keep those separate from the saved credentials.
  const lock = join(dirname(credentials), 'locks', basename(credentials))
  const previous = queues.get(key) ?? Promise.resolve()
  const next = previous
    .catch(() => undefined)
    .then(() =>
      withFileTransactionLock(lock, async () => {
        if (!moving) {
          await assertBotHomePathNotMoving(folder)
        }
        return work()
      })
    )
  queues.set(key, next)
  void next
    .catch(() => undefined)
    .finally(() => {
      if (queues.get(key) === next) {
        queues.delete(key)
      }
    })
  return next
}

export function botHomeCredentialsMoveTransaction<T>(
  from: string,
  to: string,
  work: () => Promise<T>
) {
  return credentialsTransaction(from, () => credentialsTransaction(to, work, true), true)
}
