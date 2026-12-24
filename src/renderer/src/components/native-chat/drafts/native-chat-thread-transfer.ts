import {
  THREAD_DRAFT_GUARD,
  isGuard,
  isSend,
  isReceipt,
  type FirstSend,
  type ThreadTransfer,
  type Guard,
  type Receipt
} from './thread-draft-receipts'
import { committedTransaction, settledRequest } from '@/app-shell/storage/indexeddb-connection'

import { structuredAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
export const draftWriter = createNonSecureContextUuid()
export { CONFLICT }
import { firstSendTransactions, SEND, CONFLICT } from './thread-send-transactions'
export type { FirstSend, ThreadTransfer } from './thread-draft-receipts'
// IDB 的序列化对象与解析后的字段顺序可能不同。
function same(left: unknown, right: unknown) {
  const fingerprint = (value: unknown) =>
    structuredAgentSessionPayloadFingerprint({
      method: 'draft',
      sessionId: 'draft',
      fields: { value: value ?? null }
    })
  return fingerprint(left) === fingerprint(right)
}
// 同一分区的其他窗口只重读已提交的数据。
function broadcast(...scopes: string[]) {
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('orca-native-chat-composer-drafts')
    for (const scopeKey of scopes) {
      channel.postMessage({ scopeKey, thread: draftWriter })
    }
    channel.close()
  }
}
export { THREAD_DRAFT_GUARD }
const GUARD = THREAD_DRAFT_GUARD
export const TRANSFER = 'thread-transfer-v1'
type Action = 'reserve' | 'copy' | 'activate' | 'retire' | 'release'

// 一次读写事务内先核对两端版本，再发布回执或清理来源。
export function threadDraftTransactions(database: () => Promise<IDBDatabase>) {
  const conflicts = new Map<string, { scope: string; draft: unknown }>()
  const seen = new Map<string, number>()
  const foreignSend = new Set<string>()
  const first = new Set<string>()
  const sending = new Map<string, FirstSend>()
  const blocked = new Set<string>()
  const retired = new Set<string>()
  const receipts = new Map<string, Receipt>()
  const version = (guard?: Guard) => guard?.revision ?? 0
  // 保护状态可以更新，未落盘的输入只能按编辑时的基线写入。
  const observed = new Map<string, number>()
  const observe = (scope: string, guard: Guard, adopt = true) => {
    if (guard.revision < (observed.get(scope) ?? 0)) {
      return false
    }
    observed.set(scope, guard.revision)
    if (adopt) {
      seen.set(scope, guard.revision)
    }
    if (guard.sending && !sending.has(scope)) {
      foreignSend.add(scope)
    }
    if (!guard.sending) {
      foreignSend.delete(scope)
      sending.delete(scope)
    }
    if (!guard.operation && blocked.has(scope)) {
      for (const [id, receipt] of receipts) {
        if (receipt.from === scope || receipt.to === scope) {
          receipts.delete(id)
        }
      }
    }
    if (guard.first) {
      first.add(scope)
    } else {
      first.delete(scope)
    }
    if (guard.retired) {
      retired.add(scope)
    } else {
      retired.delete(scope)
    }
    if (guard.operation || guard.retired) {
      blocked.add(scope)
    } else {
      blocked.delete(scope)
    }
    return true
  }
  const restore = (key: IDBValidKey, value: unknown, adopt = true) => {
    if (!Array.isArray(key) || typeof key[1] !== 'string') {
      return false
    }
    if (key[0] === CONFLICT && typeof key[2] === 'string') {
      conflicts.set(key[2], { scope: key[1], draft: value })
    }
    if (key[0] === GUARD) {
      if (!isGuard(value)) {
        throw new Error('invalid_thread_guard')
      }
      return observe(key[1], value, adopt)
    }
    if (key[0] === SEND) {
      if (!isSend(value, key[1], key[2])) {
        throw new Error('invalid_thread_send')
      }
      foreignSend.delete(key[1])
      sending.set(key[1], value)
    }
    if (key[0] === TRANSFER) {
      if (!isReceipt(value, key[1])) {
        throw new Error('invalid_thread_receipt')
      }
      receipts.set(key[1], value)
    }
    return true
  }
  const protectedScope = (key: string) =>
    foreignSend.has(key) ||
    blocked.has(key) ||
    Array.from(receipts.values()).some((r) => r.from === key || r.to === key)
  // 写入、删除、旧版搬迁共享同一个版本栅栏。版本墓碑防止旧窗口复活已删草稿。
  const journalSafe = (scope: string, revision?: number) =>
    !protectedScope(scope) && !sending.has(scope) && (seen.get(scope) ?? 0) === (revision ?? 0)
  const check = (
    store: IDBObjectStore,
    keys: readonly string[],
    editing = false,
    adopt?: () => boolean
  ) => {
    const requests = [...new Set(keys.filter((k) => k.startsWith('agent-session:')))].map(
      (key) => ({ key, read: store.get([GUARD, key]) })
    )
    return () => {
      for (const { key, read } of requests) {
        const current: Guard | undefined = read.result
        if (
          current?.operation ||
          current?.retired ||
          (current?.sending &&
            (!editing || sending.get(key)?.clientMessageId !== current.sending)) ||
          version(current) !== (seen.get(key) ?? 0)
        ) {
          throw new Error('thread_draft_changed')
        }
        const next = { ...current, revision: version(current) + 1 }
        store.put(next, [GUARD, key])
        store.transaction.addEventListener('complete', () => {
          if (!adopt || adopt()) {
            observe(key, next)
          }
        })
      }
    }
  }
  const transfer = async (
    action: Action,
    input: ThreadTransfer,
    adopt?: (scope: string) => boolean
  ) => {
    const { from, to, id } = input
    if (from === to || !id || ![from, to].every((k) => k.startsWith('agent-session:'))) {
      throw new Error('thread_transfer_invalid')
    }
    const tx = (await database()).transaction('drafts', 'readwrite')
    const done = committedTransaction(tx)
    const store = tx.objectStore('drafts')
    const get = (key: IDBValidKey) => settledRequest(store.get(key))
    try {
      const [left, right, source, target, receipt]: [
        Guard | undefined,
        Guard | undefined,
        unknown,
        unknown,
        Receipt | undefined
      ] = await Promise.all([
        get([GUARD, from]),
        get([GUARD, to]),
        get(from),
        get(to),
        get([TRANSFER, id])
      ])
      const reserved = action !== 'reserve'
      const copied = receipt?.copied === true
      const offset = !reserved ? 0 : receipt?.activated ? 3 : copied ? 2 : 1
      const legacy = reserved && receipt?.fromRevision === undefined && action === 'release'
      if (
        left?.sending ||
        right?.sending ||
        left?.retired ||
        right?.retired ||
        left?.operation !== (reserved ? id : undefined) ||
        right?.operation !== (reserved ? id : undefined) ||
        (!legacy &&
          (version(left) !== input.fromRevision + offset ||
            version(right) !== input.toRevision + offset)) ||
        (reserved &&
          (receipt?.fromRevision !== input.fromRevision ||
            receipt?.toRevision !== input.toRevision ||
            receipt?.history !== input.history)) ||
        (action === 'copy' && copied) ||
        (action === 'activate' && (!copied || receipt?.activated)) ||
        (reserved
          ? !receipt || receipt.from !== from || receipt.to !== to
          : Boolean(receipt || right)) ||
        !same(source, input.source) ||
        !same(target, copied ? input.target : null) ||
        (reserved && !same(receipt?.target, input.target)) ||
        (action === 'retire' && (!copied || !receipt?.activated))
      ) {
        throw new Error('thread_transfer_conflict')
      }
      const end = action === 'retire' || action === 'release'
      const nextLeft = {
        first: left?.first,
        revision: version(left) + 1,
        ...(end ? {} : { operation: id }),
        ...(action === 'retire' ? { retired: true } : {})
      }
      const nextRight = {
        first: true,
        revision: version(right) + 1,
        ...(end ? {} : { operation: id })
      }
      store.put(nextLeft, [GUARD, from])
      store.put(nextRight, [GUARD, to])
      if (action === 'copy' && input.target) {
        store.put(input.target, to)
      }
      if (action === 'retire') {
        store.delete(from)
      }
      const next = {
        ...input,
        copied: copied || action === 'copy',
        activated: action === 'activate' || receipt?.activated === true
      }
      if (end) {
        store.delete([TRANSFER, id])
      } else {
        store.put(next, [TRANSFER, id])
      }
      await done
      observe(from, nextLeft, adopt?.(from))
      observe(to, nextRight, adopt?.(to))
      broadcast(from, to)
      if (end) {
        receipts.delete(id)
      } else {
        receipts.set(id, next)
      }
    } catch (error) {
      try {
        tx.abort()
      } catch {
        /* 已由 IndexedDB 回滚 */
      }
      await done.catch(() => {})
      throw error
    }
  }
  return {
    first,
    conflicts,
    retired,
    // 仅宿主确认重开的旧标签可开启新版本，旧窗口仍不能写入。
    reopen: async (scope: string, revision: number) => {
      const tx = (await database()).transaction('drafts', 'readwrite')
      const done = committedTransaction(tx)
      const store = tx.objectStore('drafts')
      const entry: Guard | undefined = await settledRequest(store.get([GUARD, scope]))
      if (!entry?.retired || entry.revision !== revision || entry.operation || entry.sending) {
        await done
        return
      }
      const next = { revision: revision + 1 }
      store.put(next, [GUARD, scope])
      await done
      observe(scope, next)
      broadcast(scope)
    },
    dismiss: async (scope: string, id: string) => {
      const tx = (await database()).transaction('drafts', 'readwrite')
      tx.objectStore('drafts').delete([CONFLICT, scope, id])
      await committedTransaction(tx)
      conflicts.delete(id)
    },
    sending,
    ...firstSendTransactions(database, sending, seen, observe, same, broadcast, restore),
    journalSafe,
    same,
    check,
    restore,
    protectedScope,
    transfer,
    receipts,
    versionOf: (scope: string) => seen.get(scope) ?? 0
  }
}
