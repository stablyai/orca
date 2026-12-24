import { SEND } from './thread-send-transactions'
import { isGuard } from './thread-draft-receipts'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  CONFLICT,
  TRANSFER,
  threadDraftTransactions,
  THREAD_DRAFT_GUARD
} from './native-chat-thread-transfer'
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

  const thread = threadDraftTransactions(database)
  const change = async (
    keys: readonly string[],
    apply: (drafts: IDBObjectStore) => void,
    draft?: StoredNativeChatComposerDraft
  ): Promise<void> => {
    const transaction = (await database()).transaction(DRAFTS, 'readwrite')
    const done = committedTransaction(transaction)
    try {
      const store = transaction.objectStore(DRAFTS)
      const check = thread.check(store, keys, !!draft)
      let conflict = false
      if (keys.some((key) => key.startsWith('agent-session:'))) {
        const barrier = store.get(keys[0]!)
        barrier.onsuccess = () => {
          try {
            check()
            apply(store)
          } catch (error) {
            if (draft && error instanceof Error && error.message === 'thread_draft_changed') {
              // 同一事务保存迟写副本，原草稿、回执和附件仍归原所有者。
              conflict = true
              const address = [CONFLICT, keys[0]!, createNonSecureContextUuid()]
              store.put(draft, address)
              transaction.addEventListener('complete', () => thread.restore(address, draft))
            } else {
              transaction.abort()
            }
          }
        }
        await done
        if (conflict) {
          throw new Error('thread_draft_changed')
        }
        return
      }
      apply(store)
    } catch (error) {
      // A later request can throw synchronously after the first one was already queued.
      try {
        transaction.abort()
      } catch {
        /* 已回滚 */
      }
      await done.catch(() => {})
      throw error
    }
    // Why: commit now rather than when the task ends, so a quit right after still lands it.
    transaction.commit?.()
    await done
  }

  return {
    thread,
    loadAll: async (receipts, adopt) => {
      const drafts = (await database()).transaction(DRAFTS, 'readonly').objectStore(DRAFTS)
      const [keys, values] = await Promise.all([
        settledRequest(drafts.getAllKeys()),
        settledRequest(drafts.getAll())
      ])
      const loaded = new Map<string, unknown>()
      if (Array.isArray(keys) && Array.isArray(values)) {
        keys.forEach((key, index) => {
          thread.restore(
            key,
            values[index],
            Array.isArray(key) && typeof key[1] === 'string' ? adopt?.(key[1]) : true
          )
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
    read: async (scopeKey, adopt) => {
      const store = (await database()).transaction(DRAFTS, 'readonly').objectStore(DRAFTS)
      const read = settledRequest(store.get(scopeKey))
      if (adopt && scopeKey.startsWith('agent-session:')) {
        const guardAddress = [THREAD_DRAFT_GUARD, scopeKey]
        const [value, guard] = await Promise.all([read, settledRequest(store.get(guardAddress))])
        // 另一窗口可能在广播认领后退出。和版本同事务读取回执，接替观察而不重发。
        const pending =
          isGuard(guard) &&
          guard.sending &&
          thread.sending.get(scopeKey)?.clientMessageId !== guard.sending
            ? [SEND, scopeKey, guard.sending]
            : undefined
        const receipt = isGuard(guard) && guard.operation ? [TRANSFER, guard.operation] : undefined
        const [send, transfer] = await Promise.all([
          pending ? settledRequest(store.get(pending)) : undefined,
          receipt ? settledRequest(store.get(receipt)) : undefined
        ])
        if (guard && thread.restore(guardAddress, guard, adopt())) {
          if (receipt && transfer) {
            thread.restore(receipt, transfer)
          }
          if (pending && send) {
            thread.restore(pending, send)
          }
        }
        return value
      }
      return read
    },
    write: (scopeKey, draft: StoredNativeChatComposerDraft, receipt) =>
      change(
        [scopeKey],
        (drafts) => {
          if (receipt) {
            drafts.put(Date.now(), [RECEIPT, receipt])
          }
          drafts.put(draft, scopeKey)
        },
        draft
      ),
    remove: (scopeKeys, receipts = []) =>
      change(scopeKeys, (drafts) => {
        for (const id of receipts) {
          drafts.delete([RECEIPT, id])
        }
        for (const scopeKey of scopeKeys) {
          drafts.delete(scopeKey)
        }
      }),
    update: async (scopeKey, apply, retire, receipts = [], handoff) => {
      const transaction = (await database()).transaction(DRAFTS, 'readwrite')
      const done = committedTransaction(transaction)
      const drafts = transaction.objectStore(DRAFTS)
      // Requests in one transaction finish in order, so the last read sees every source.
      const sources = new Map<string, unknown>()
      const retired = [...(retire ?? [])]
      for (const key of retired) {
        const source = drafts.get(key)
        source.onsuccess = () => sources.set(key, source.result)
      }
      // Another renderer can finish the same recovery between loadAll and this transaction.
      const prior = receipts.map((id) =>
        id.includes(':')
          ? [drafts.get([RECEIPT, id]), drafts.get([RECEIPT, id.split(':', 1)[0]!])]
          : undefined
      )
      const check = thread.check(drafts, [scopeKey, ...retired], false, handoff?.adopt)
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
          check()
          for (const id of receipts) {
            drafts.put(Date.now(), [RECEIPT, id])
          }
          if (next) {
            drafts.put(next, scopeKey)
          } else {
            drafts.delete(scopeKey)
          }
          if (!handoff?.copy) {
            for (const key of sources.keys()) {
              drafts.delete(key)
            }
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
