import { committedTransaction, indexedDbConnection } from '@/app-shell/storage/indexeddb-connection'
import { BOT_FOLDER_KEY } from './bot-folder-preference'

let lockDatabase: ReturnType<typeof indexedDbConnection> | undefined

// HTTP origins lack Web Locks. IndexedDB serializes readwrite callbacks on the same store across tabs.
export async function withBotStorageLock(key: string, commit: () => boolean): Promise<boolean> {
  if (navigator.locks) {
    return navigator.locks.request(key, commit)
  }
  lockDatabase ??= indexedDbConnection(indexedDB, BOT_FOLDER_KEY, 1, (db) =>
    db.createObjectStore('lock')
  )
  const transaction = (await lockDatabase()).transaction('lock', 'readwrite')
  const done = committedTransaction(transaction)
  let saved = false
  transaction.objectStore('lock').get(key).onsuccess = () => {
    try {
      saved = commit()
    } catch {
      transaction.abort()
    }
  }
  await done
  return saved
}
