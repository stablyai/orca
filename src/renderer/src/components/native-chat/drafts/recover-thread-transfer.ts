import { threadTransferFinished } from './thread-editor-lease'
import { afterTransferOwner } from './thread-receipt-recovery'
import { offerThreadConflicts } from './thread-conflict-recovery'
import type { NativeChatComposerDraftJournalSnapshot } from './native-chat-composer-draft-journal'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'

import { structuredAgentSessionIdOfDraftScope } from './native-chat-draft-scope'
import {
  load,
  hasLocalChange,
  installNativeChatDraftRecord,
  reconcileRestoredImageChecks,
  records,
  notifyScope
} from './native-chat-composer-draft-memory'
import { snapshotNativeChatComposerDraftJournal } from './native-chat-composer-draft-journal'
import type { NativeChatComposerDraftStorage } from './native-chat-composer-draft-storage'

// 恢复引入的新附件需要重新验证，已完成的检查无需重做。
function installRecoveredDraft(
  scope: string,
  draft: ReturnType<typeof parseStoredNativeChatComposerDraft>
) {
  reconcileRestoredImageChecks(scope, draft?.images ?? [], records.get(scope)?.images ?? [])
  installNativeChatDraftRecord(scope, draft ?? undefined)
}

const retrying = new Map<string, ReturnType<typeof setTimeout>>()
// 只有连接状态未知时需要重试。Web Lock 自身负责等待原窗口退出。
export function recoverThreadTransfers(storage: NativeChatComposerDraftStorage) {
  const thread = storage.thread
  if (!thread || !navigator.locks) {
    return Promise.resolve()
  }
  const jobs = Array.from(thread.receipts.values(), async (receipt) => {
    const { from, to, id: operation } = receipt
    const sessionId = structuredAgentSessionIdOfDraftScope(from)
    const targetId = structuredAgentSessionIdOfDraftScope(to)
    if (!sessionId || !targetId) {
      return
    }
    await afterTransferOwner(storage, receipt, async (current, values) => {
      const { unsentThread } = await import('@/lib/agent-session/unsent-thread')
      const ids = { sessionId, targetId, operation }
      const result = await unsentThread({ action: 'recover', ...ids }).catch(() => null)
      if (current.activated && result?.retired === undefined) {
        throw new Error('thread_retirement_unconfirmed')
      }
      const clean = () =>
        !hasLocalChange(from) &&
        !hasLocalChange(to) &&
        !snapshotNativeChatComposerDraftJournal().some(
          (entry) => entry.scopeKey === from || entry.scopeKey === to
        )
      let retire = false
      if (result?.retired && current.activated && current.history) {
        const { retireThreadHistory } = await import('../../sidebar/threads/thread-history-storage')
        retire = await retireThreadHistory(
          current.profile,
          current.workspace,
          sessionId,
          current.history,
          operation
        )
      }
      if (result?.retired === false) {
        await unsentThread({ action: 'release', ...ids }).catch(() => null)
      }
      retire = retire && clean()
      await thread.transfer(retire ? 'retire' : 'release', current, (key) => !hasLocalChange(key))
      for (const [index, key] of [from, to].entries()) {
        if (!hasLocalChange(key)) {
          installRecoveredDraft(
            key,
            retire && key === from ? null : parseStoredNativeChatComposerDraft(values[index])
          )
        }
        notifyScope(key)
      }
      threadTransferFinished(targetId)
    }).catch(() => {
      if (!retrying.has(operation) && thread.receipts.has(operation)) {
        retrying.set(
          operation,
          setTimeout(() => {
            retrying.delete(operation)
            if (thread.receipts.has(operation)) {
              void recoverThreadTransfers(storage)
            }
          }, 2000)
        )
      }
    })
  })
  return Promise.all(jobs).then(() => undefined)
}

// 重放前隔离回执两端和冲突版本。
export function isolateTransfers(
  storage: NativeChatComposerDraftStorage,
  loaded: ReadonlyMap<string, unknown>,
  journal: NativeChatComposerDraftJournalSnapshot
) {
  // 先隔离转移中的两端，未确认的 journal 留给恢复流程处理。
  const safe = journal.filter(
    (entry) =>
      !storage.thread ||
      (storage.thread.journalSafe(entry.scopeKey, entry.revision) &&
        (!('transfer' in entry) ||
          !entry.transfer?.from.some((key) => storage.thread?.protectedScope(key))))
  )
  const available = new Map(loaded)
  for (const [scope, value] of loaded) {
    if (!storage.thread?.protectedScope(scope)) {
      continue
    }
    available.delete(scope)
    const draft = parseStoredNativeChatComposerDraft(value)
    if (draft && !load.editedBeforeLoad.has(scope)) {
      installRecoveredDraft(scope, draft)
      notifyScope(scope)
    }
  }
  return { available, safe }
}
// 完成本地加载后再向宿主对账。
export function resumeTransfers(storage: NativeChatComposerDraftStorage) {
  const thread = storage.thread
  if (!thread) {
    return
  }
  for (const send of thread.sending.values()) {
    void import('./thread-first-send').then(({ watchThreadSend }) => watchThreadSend(send))
  }
  void recoverThreadTransfers(storage).finally(() => offerThreadConflicts(thread))
}

// 显式重开的标签允许写入新草稿，不能复用旧切换凭据或重放旧编辑。
export async function resumeReopenedThread(scope: string) {
  const sessionId = structuredAgentSessionIdOfDraftScope(scope)
  if (!sessionId) {
    return
  }
  if (!load.hydrated) {
    const { hydrateNativeChatComposerDrafts } = await import('./native-chat-composer-draft-load')
    await hydrateNativeChatComposerDrafts()
  }
  const thread = nativeChatComposerDraftStorage().thread
  if (!thread?.retired.has(scope)) {
    return
  }
  const revision = thread.versionOf(scope)
  const { unsentThread } = await import('@/lib/agent-session/unsent-thread')
  const result = await unsentThread({ action: 'inspect', sessionId, protectionOnly: true })
  if (result.reopened && !hasLocalChange(scope)) {
    await thread.reopen(scope, revision)
    notifyScope(scope)
  }
}
