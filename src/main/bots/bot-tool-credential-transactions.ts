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

export function readInBotToolOrder<T>(folder: string, work: () => Promise<T>) {
  return credentialsTransaction(folder, work, 'read')
}

function credentialsTransaction<T>(
  folder: string,
  work: () => Promise<T> | T,
  mode: 'read' | 'write' | 'move' = 'write'
) {
  const key = resolve(folder)
  const guarded = async () => {
    if (mode !== 'move') {
      await assertBotHomePathNotMoving(folder)
    }
    return work()
  }
  const previous = queues.get(key) ?? Promise.resolve()
  const next = previous
    .catch(() => undefined)
    .then(() => {
      if (mode === 'read') {
        return guarded()
      }
      const credentials = botToolCredentialsPath(key)
      // The lock helper manages its directory permissions. Keep those separate from the saved credentials.
      const lock = join(dirname(credentials), 'locks', basename(credentials))
      return withFileTransactionLock(lock, guarded)
    })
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
  return credentialsTransaction(from, () => credentialsTransaction(to, work, 'move'), 'move')
}

/** Only for a refresh already holding its flight lease. A pending move must allow the rotated
 * token to commit before refusing the move. The callback still verifies the credential revision. */
export function finishBotToolOAuthRefreshTransaction<T>(
  folder: string,
  work: () => Promise<T> | T
) {
  return credentialsTransaction(folder, work, 'move')
}
