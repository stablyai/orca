// Keep persistence thin; the draft store owns merge and lifecycle policy.

import {
  committedTransaction,
  indexedDbConnection,
  settledRequest
} from '@/app-shell/storage/indexeddb-connection'
import type {
  NativeChatComposerDraftStorage,
  StoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'

const DATABASE_NAME = 'orca-native-chat-composer-drafts'
const DATABASE_VERSION = 1
const DRAFTS = 'drafts'

// Older renderers skip array keys but can rewrite a draft without its transfer ID.
const RECEIPT = 'pane-transfer'

export function createIndexedDbNativeChatComposerDraftStorage(
  factory: IDBFactory
): NativeChatComposerDraftStorage {
  const database = indexedDbConnection(factory, DATABASE_NAME, DATABASE_VERSION, (db) => {
    if (!db.objectStoreNames.contains(DRAFTS)) {
      db.createObjectStore(DRAFTS)
    }
  })

  const change = async (apply: (drafts: IDBObjectStore) => void): Promise<void> => {
    const transaction = (await database()).transaction(DRAFTS, 'readwrite')
    const done = committedTransaction(transaction)
    try {
      apply(transaction.objectStore(DRAFTS))
    } catch (error) {
      // A later request can throw synchronously after the first one was already queued.
      transaction.abort()
      await done.catch(() => {})
      throw error
    }
    // Why: commit now rather than when the task ends, so a quit right after still lands it.
    transaction.commit?.()
    await done
  }

  return {
    loadAll: async (receipts) => {
      const drafts = (await database()).transaction(DRAFTS, 'readonly').objectStore(DRAFTS)
      const [keys, values] = await Promise.all([
        settledRequest(drafts.getAllKeys()),
        settledRequest(drafts.getAll())
      ])
      const loaded = new Map<string, unknown>()
      if (Array.isArray(keys) && Array.isArray(values)) {
        keys.forEach((key, index) => {
          if (typeof key === 'string') {
            loaded.set(key, values[index])
          } else if (
            Array.isArray(key) &&
            key[0] === RECEIPT &&
            typeof key[1] === 'string' &&
            typeof values[index] === 'number'
          ) {
            receipts?.set(key[1], values[index])
          }
        })
      }
      return loaded
    },
    read: async (scopeKey) =>
      settledRequest(
        (await database()).transaction(DRAFTS, 'readonly').objectStore(DRAFTS).get(scopeKey)
      ),
    write: (scopeKey, draft: StoredNativeChatComposerDraft, receipt) =>
      change((drafts) => {
        if (receipt) {
          drafts.put(Date.now(), [RECEIPT, receipt])
        }
        drafts.put(draft, scopeKey)
      }),
    remove: (scopeKeys, receipts = []) =>
      change((drafts) => {
        for (const id of receipts) {
          drafts.delete([RECEIPT, id])
        }
        for (const scopeKey of scopeKeys) {
          drafts.delete(scopeKey)
        }
      }),
    update: async (scopeKey, apply, retire, receipts = []) => {
      const transaction = (await database()).transaction(DRAFTS, 'readwrite')
      const done = committedTransaction(transaction)
      const drafts = transaction.objectStore(DRAFTS)
      // Requests in one transaction finish in order, so the last read sees every source.
      const sources = new Map<string, unknown>()
      for (const key of retire ?? []) {
        const source = drafts.get(key)
        source.onsuccess = () => sources.set(key, source.result)
      }
      // Another renderer can finish the same recovery between loadAll and this transaction.
      const prior = receipts.map((id) =>
        id.includes(':')
          ? [drafts.get([RECEIPT, id]), drafts.get([RECEIPT, id.split(':', 1)[0]!])]
          : undefined
      )
      const read = drafts.get(scopeKey)
      let failure: { error: unknown } | undefined
      // Why inside the read's callback: the write must land in the same transaction as the read.
      read.onsuccess = () => {
        try {
          const next = apply(
            read.result,
            sources,
            new Set(receipts.filter((_, i) => prior[i]?.some((request) => request.result != null)))
          )
          if (next === undefined) {
            return
          }
          for (const id of receipts) {
            drafts.put(Date.now(), [RECEIPT, id])
          }
          if (next) {
            drafts.put(next, scopeKey)
          } else {
            drafts.delete(scopeKey)
          }
          for (const key of sources.keys()) {
            drafts.delete(key)
          }
          transaction.commit?.()
        } catch (error) {
          failure = { error }
          transaction.abort()
        }
      }
      await done.catch((error: unknown) => {
        throw failure ? failure.error : error
      })
    }
  }
}
