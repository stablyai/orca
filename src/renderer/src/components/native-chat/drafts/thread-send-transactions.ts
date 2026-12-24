import { committedTransaction, settledRequest } from '@/app-shell/storage/indexeddb-connection'
import type { StoredNativeChatComposerDraft } from './native-chat-composer-draft-storage'
import { createStructuredAgentSessionOperationId } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { THREAD_DRAFT_GUARD as GUARD, type Guard, type FirstSend } from './thread-draft-receipts'
export const CONFLICT = 'thread-conflict-v1'
export const SEND = 'thread-first-send-v1'

// 在创建目标前同步标记，确保刷新后尚未加载 IDB 也能区分普通会话。
export function markThreadTarget(scope: string) {
  localStorage.setItem(`${SEND}:${scope}`, '1')
}
// 标记只用于决定是否检查宿主，不能授权清稿。
export function markedThreadTarget(scope: string) {
  try {
    return localStorage.getItem(`${SEND}:${scope}`) === '1'
  } catch {
    return false
  }
}
// 首发认领和结算都在单个写事务里核对持久快照。
export function firstSendTransactions(
  database: () => Promise<IDBDatabase>,
  sending: Map<string, FirstSend>,
  seen: Map<string, number>,
  observe: (scope: string, guard: Guard) => void,
  same: (a: unknown, b: unknown) => boolean,
  broadcast: (...keys: string[]) => void,
  restore: (key: IDBValidKey, value: unknown) => void
) {
  // 事务排他地核对版本并分配消息 ID，另一个窗口不能抢发同一版。
  const claim = async (
    scope: string,
    fingerprint: string,
    draft: StoredNativeChatComposerDraft | null,
    protectedByHost = false,
    revision = seen.get(scope) ?? 0
  ) => {
    const tx = (await database()).transaction('drafts', 'readwrite')
    const done = committedTransaction(tx)
    const store = tx.objectStore('drafts')
    const [guard, stored]: [Guard | undefined, unknown] = await Promise.all([
      settledRequest(store.get([GUARD, scope])),
      settledRequest(store.get(scope))
    ])
    const live = guard ?? { revision: 0 }
    if (
      !same(stored, draft) ||
      !(live.first || protectedByHost) ||
      live.retired ||
      live.operation ||
      live.sending ||
      live.revision !== revision ||
      live.revision !== (seen.get(scope) ?? 0)
    ) {
      await done
      return null
    }
    const clientMessageId = createStructuredAgentSessionOperationId(createNonSecureContextUuid)
    const send = { scope, clientMessageId, fingerprint, revision: live.revision, draft }
    store.put({ ...live, first: true, sending: clientMessageId }, [GUARD, scope])
    store.put(send, [SEND, scope, clientMessageId])
    await done
    sending.set(scope, send)
    broadcast(scope)
    return send
  }
  // 拒绝时在移除回执的同一事务保存原稿，提交后再决定是否需要保留副本。
  const finish = async (
    send: FirstSend,
    result: 'accepted' | 'rejected' | 'changed',
    unchanged: () => boolean
  ) => {
    const { scope, clientMessageId } = send
    const initial = unchanged()
    const tx = (await database()).transaction('drafts', 'readwrite')
    const done = committedTransaction(tx)
    const store = tx.objectStore('drafts')
    const guard: Guard | undefined = await settledRequest(store.get([GUARD, scope]))
    if (guard?.sending !== clientMessageId) {
      await done
      if (sending.get(scope) === send) {
        sending.delete(scope)
      }
      return false
    }
    const next = {
      ...guard,
      sending: undefined,
      first: result === 'rejected',
      revision: guard.revision + 1
    }
    const original =
      guard.revision === send.revision && same(await settledRequest(store.get(scope)), send.draft)
    const stable = original && initial && unchanged()
    // 最后一笔请求到 complete 之间仍可能有新输入。
    const conflict = result === 'rejected' && send.draft ? [CONFLICT, scope, clientMessageId] : null
    if (conflict) {
      store.put(send.draft, conflict)
    }
    if (result === 'accepted' && original) {
      store.delete(scope)
    }
    store.put(next, [GUARD, scope])
    store.delete([SEND, scope, clientMessageId])
    await done
    if (conflict) {
      restore(conflict, send.draft)
    }
    if ((seen.get(scope) ?? 0) === guard.revision) {
      observe(scope, next)
    }
    sending.delete(scope)
    if (result !== 'rejected') {
      try {
        localStorage.removeItem(`${SEND}:${scope}`)
      } catch {
        // 下一次仍以宿主和事务记录为准。
      }
    }
    broadcast(scope)
    return stable && unchanged()
  }
  return { claim, finish }
}
