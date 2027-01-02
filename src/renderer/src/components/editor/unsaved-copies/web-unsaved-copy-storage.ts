// Unsaved texts a web page keeps in its browser, like an editor's swap files. IndexedDB, so they do not
// compete with settings for localStorage's small limit.

import {
  committedTransaction,
  indexedDbConnection,
  settledRequest
} from '@/app-shell/storage/indexeddb-connection'
import { isPlainRecord } from '#shared/validation/plain-record'

const COPIES = 'copies'
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000

export type UnsavedCopy = {
  readonly id: string
  readonly environmentId: string
  readonly worktreeId: string
  readonly filePath: string
  readonly relativePath: string
  readonly language: string
  readonly content: string
  /** The version on disk the text was based on. */
  readonly diskSignature?: string
  readonly savedAt: number
  /** The page that types on it still; absent once its tab closed. */
  readonly pageId?: string
  /** From a cell left open while its document was replaced: restoring it undoes that change. */
  readonly isBehind?: boolean
}

let connection: ReturnType<typeof indexedDbConnection> | null = null

function database(): Promise<IDBDatabase> {
  // Opened on first use: only a web page has these copies.
  connection ??= indexedDbConnection(indexedDB, 'orca-unsaved-copies', 1, (db) => {
    if (!db.objectStoreNames.contains(COPIES)) {
      db.createObjectStore(COPIES, { keyPath: 'id' })
    }
  })
  return connection()
}

function parseCopy(value: unknown): UnsavedCopy | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { id, environmentId, worktreeId, filePath, relativePath, language, content, savedAt } =
    value
  return typeof id === 'string' &&
    typeof environmentId === 'string' &&
    typeof worktreeId === 'string' &&
    typeof filePath === 'string' &&
    typeof relativePath === 'string' &&
    typeof language === 'string' &&
    typeof content === 'string' &&
    typeof savedAt === 'number'
    ? {
        id,
        environmentId,
        worktreeId,
        filePath,
        relativePath,
        language,
        content,
        savedAt,
        ...(typeof value.diskSignature === 'string' ? { diskSignature: value.diskSignature } : {}),
        ...(typeof value.pageId === 'string' ? { pageId: value.pageId } : {}),
        ...(value.isBehind === true ? { isBehind: true } : {})
      }
    : null
}

/** One after the other: an older write must not land over a newer one, nor a read miss a change made before it. */
let lastWork: Promise<unknown> = Promise.resolve()
function inOrder<T>(work: () => Promise<T>): Promise<T> {
  const result = lastWork.then(work)
  lastWork = result.catch(() => {})
  return result
}

/** `consumed` copies go only while they are still the version given: another page may have typed on. */
export function changeStoredCopies(change: {
  written?: readonly UnsavedCopy[]
  removedIds?: readonly string[]
  consumed?: readonly UnsavedCopy[]
}): Promise<void> {
  const { written = [], removedIds = [], consumed = [] } = change
  return inOrder(async () => {
    const transaction = (await database()).transaction(COPIES, 'readwrite')
    const done = committedTransaction(transaction)
    const copies = transaction.objectStore(COPIES)
    for (const copy of written) {
      copies.put(copy)
    }
    for (const id of removedIds) {
      copies.delete(id)
    }
    for (const copy of consumed) {
      const request = copies.get(copy.id)
      request.onsuccess = () => {
        const stored = parseCopy(request.result)
        if (stored?.savedAt === copy.savedAt && stored.content === copy.content) {
          copies.delete(copy.id)
        }
      }
    }
    if (consumed.length === 0) {
      // Committed now rather than when the task ends, so a page closing right after still lands it.
      transaction.commit?.()
    }
    await done
  })
}

/** Every page's copies; the ones past their age go. */
export async function readStoredCopies(): Promise<UnsavedCopy[]> {
  const values: unknown[] = await inOrder(async () =>
    settledRequest((await database()).transaction(COPIES, 'readonly').objectStore(COPIES).getAll())
  )
  const copies = values.flatMap((value) => parseCopy(value) ?? [])
  const oldest = Date.now() - MAX_AGE_MS
  const expired = copies.filter(({ savedAt }) => savedAt < oldest)
  if (expired.length > 0) {
    void changeStoredCopies({ consumed: expired }).catch(() => {})
  }
  return copies.filter(({ savedAt }) => savedAt >= oldest)
}
